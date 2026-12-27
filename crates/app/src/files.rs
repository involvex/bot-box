//! Runner workspace file browser over worker RPC (`/v1/workspace/files`).

use std::fs;
use std::io::{Read, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::path::PathBuf;
use std::time::Duration;

use rune::{Tx, Waker};
use serde::Deserialize;

use crate::stream::{parse_worker_url, WorkerEndpoint};
use crate::State;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FileEntry {
    pub name: String,
    pub size: u64,
    pub kind: String,
}

impl FileEntry {
    pub fn is_dir(&self) -> bool {
        self.kind == "dir"
    }

    pub fn line(&self) -> String {
        if self.is_dir() {
            format!("{}/", self.name)
        } else if self.size >= 1024 {
            format!("{} ({} KiB)", self.name, self.size / 1024)
        } else {
            format!("{} ({} B)", self.name, self.size)
        }
    }
}

#[derive(Deserialize)]
struct EntryDto {
    name: String,
    #[serde(default)]
    size: u64,
    #[serde(default)]
    kind: String,
}

#[derive(Deserialize)]
struct ListResponse {
    items: Vec<EntryDto>,
}

#[derive(Deserialize)]
struct ContentResponse {
    name: String,
    #[serde(default)]
    size: u64,
    #[serde(default)]
    text: String,
    #[serde(default)]
    truncated: bool,
    #[serde(default, rename = "dataBase64")]
    data_base64: String,
}

enum FileNote {
    List {
        items: Vec<FileEntry>,
        prefix: String,
    },
    Preview {
        name: String,
        body: String,
        status: String,
    },
    Uploaded {
        name: String,
        size: u64,
        prefix: String,
    },
    Saved {
        name: String,
        path: String,
        size: u64,
    },
    Changed {
        prefix: String,
        status: String,
    },
    Failed(String),
}

#[derive(Deserialize)]
struct WriteResponse {
    #[serde(default)]
    name: String,
    #[serde(default)]
    size: u64,
}

struct FileInbox {
    notes: Vec<FileNote>,
    waker: Option<Waker>,
    busy: bool,
}

static FILES: std::sync::Mutex<FileInbox> = std::sync::Mutex::new(FileInbox {
    notes: Vec::new(),
    waker: None,
    busy: false,
});

pub fn install_waker(waker: Waker) {
    if let Ok(mut inbox) = FILES.lock() {
        inbox.waker = Some(waker);
    }
}

pub fn poll(state: &mut State, tx: &mut Tx) -> bool {
    let notes = match FILES.lock() {
        Ok(mut inbox) => {
            let notes = std::mem::take(&mut inbox.notes);
            if !notes.is_empty() {
                inbox.busy = false;
            }
            notes
        }
        Err(_) => return false,
    };
    if notes.is_empty() {
        return false;
    }
    let mut relist: Option<String> = None;
    for note in notes {
        match note {
            FileNote::List { items, prefix } => {
                state.files_entries = items;
                state.files_prefix = prefix;
                state.files_status = format!("{} entries", state.files_entries.len());
            }
            FileNote::Preview { name, body, status } => {
                state.files_preview_name = name;
                state.files_preview = body;
                state.files_status = status;
            }
            FileNote::Uploaded { name, size, prefix } => {
                state.files_status = format!("Wrote {name} ({size} B)");
                state.files_preview_name = name;
                relist = Some(prefix);
            }
            FileNote::Saved { name, path, size } => {
                state.files_preview_name = name;
                state.files_preview = format!("Saved to {path}");
                state.files_status = format!("Saved {path} ({size} B)");
                let url = file_url(&path);
                let _ = tx.open_url_then(&url, |s: &mut State, result, _| {
                    if let Err(err) = result {
                        s.files_status = format!("{} (open failed: {err})", s.files_status);
                    }
                });
            }
            FileNote::Changed { prefix, status } => {
                state.files_status = status;
                relist = Some(prefix);
            }
            FileNote::Failed(message) => {
                state.files_status = format!("error: {message}");
            }
        }
    }
    if let Some(prefix) = relist {
        list(state, prefix);
    }
    true
}

pub fn refresh(state: &mut State) {
    let prefix = state.files_prefix.clone();
    list(state, prefix);
}

pub fn open_dir(state: &mut State, name: String) {
    list(state, name);
}

pub fn open_parent(state: &mut State) {
    let next = parent_prefix(&state.files_prefix);
    list(state, next);
}

pub fn pull(state: &mut State, name: String) {
    if is_busy() {
        return;
    }
    let agent_id = match state.agents.get(state.agent_index) {
        Some(agent) => agent.id.clone(),
        None => {
            state.files_status = "error: no agent selected".into();
            return;
        }
    };
    let endpoint = match parse_worker_url(&state.worker_url) {
        Ok(endpoint) => endpoint,
        Err(message) => {
            state.files_status = format!("error url: {message}");
            return;
        }
    };
    let team_id = state.team_id.clone();
    set_busy(true);
    state.files_status = format!("Reading {name}…");
    std::thread::spawn(move || {
        let path = format!(
            "/v1/workspace/files/content?agentId={}&name={}&teamId={}",
            url_encode(&agent_id),
            url_encode(&name),
            url_encode(&team_id),
        );
        match http_json(&endpoint, "GET", &path, None) {
            Ok(raw) => match serde_json::from_str::<ContentResponse>(&raw) {
                Ok(body) => {
                    let status = if body.truncated {
                        format!("{} ({} B, truncated)", body.name, body.size)
                    } else {
                        format!("{} ({} B)", body.name, body.size)
                    };
                    note(FileNote::Preview {
                        name: body.name,
                        body: body.text,
                        status,
                    });
                }
                Err(err) => note(FileNote::Failed(err.to_string())),
            },
            Err(err) => note(FileNote::Failed(err)),
        }
    });
}

/// Fetch raw bytes (≤512 KiB RPC) and write them to the device downloads folder.
pub fn save(state: &mut State, name: String) {
    if is_busy() {
        return;
    }
    let agent_id = match state.agents.get(state.agent_index) {
        Some(agent) => agent.id.clone(),
        None => {
            state.files_status = "error: no agent selected".into();
            return;
        }
    };
    let endpoint = match parse_worker_url(&state.worker_url) {
        Ok(endpoint) => endpoint,
        Err(message) => {
            state.files_status = format!("error url: {message}");
            return;
        }
    };
    let team_id = state.team_id.clone();
    set_busy(true);
    state.files_status = format!("Saving {name}…");
    std::thread::spawn(move || {
        let path = format!(
            "/v1/workspace/files/content?agentId={}&name={}&teamId={}&encoding=base64",
            url_encode(&agent_id),
            url_encode(&name),
            url_encode(&team_id),
        );
        match http_json(&endpoint, "GET", &path, None) {
            Ok(raw) => match serde_json::from_str::<ContentResponse>(&raw) {
                Ok(body) => match decode_base64(&body.data_base64) {
                    Ok(bytes) => match write_download(&body.name, &bytes) {
                        Ok(saved) => note(FileNote::Saved {
                            name: if body.name.is_empty() {
                                name
                            } else {
                                body.name
                            },
                            path: saved,
                            size: if body.size == 0 {
                                bytes.len() as u64
                            } else {
                                body.size
                            },
                        }),
                        Err(err) => note(FileNote::Failed(err)),
                    },
                    Err(err) => note(FileNote::Failed(err)),
                },
                Err(err) => note(FileNote::Failed(err.to_string())),
            },
            Err(err) => note(FileNote::Failed(err)),
        }
    });
}

pub fn mkdir(state: &mut State) {
    if is_busy() {
        return;
    }
    let name_raw = state.files_mkdir_name.text.trim().to_string();
    if name_raw.is_empty() {
        state.files_status = "error: folder name is empty".into();
        return;
    }
    let name = if state.files_prefix.is_empty() {
        name_raw
    } else {
        format!("{}/{}", state.files_prefix.trim_matches('/'), name_raw)
    };
    mutate_path(state, "POST", "/v1/workspace/mkdir", name, true);
}

pub fn remove(state: &mut State, name: String) {
    if is_busy() {
        return;
    }
    let agent_id = match state.agents.get(state.agent_index) {
        Some(agent) => agent.id.clone(),
        None => {
            state.files_status = "error: no agent selected".into();
            return;
        }
    };
    let team_id = state.team_id.clone();
    let path = format!(
        "/v1/workspace/files?agentId={}&name={}&teamId={}",
        url_encode(&agent_id),
        url_encode(&name),
        url_encode(&team_id),
    );
    mutate_http(state, "DELETE", path, None, format!("Deleted {name}"));
}

fn mutate_path(state: &mut State, method: &str, route: &str, name: String, created: bool) {
    let agent_id = match state.agents.get(state.agent_index) {
        Some(agent) => agent.id.clone(),
        None => {
            state.files_status = "error: no agent selected".into();
            return;
        }
    };
    let team_id = state.team_id.clone();
    let payload = serde_json::json!({
        "agentId": agent_id,
        "name": name,
        "teamId": team_id,
    });
    let status = if created {
        format!("Created {name}")
    } else {
        format!("Updated {name}")
    };
    mutate_http(
        state,
        method,
        route.to_string(),
        Some(payload.to_string()),
        status,
    );
}

fn mutate_http(
    state: &mut State,
    method: &str,
    path: String,
    body: Option<String>,
    status: String,
) {
    let endpoint = match parse_worker_url(&state.worker_url) {
        Ok(endpoint) => endpoint,
        Err(message) => {
            state.files_status = format!("error url: {message}");
            return;
        }
    };
    let prefix = state.files_prefix.clone();
    let method = method.to_string();
    set_busy(true);
    state.files_status = format!("{status}…");
    std::thread::spawn(move || match http_json(&endpoint, &method, &path, body) {
        Ok(_) => note(FileNote::Changed { prefix, status }),
        Err(err) => note(FileNote::Failed(err)),
    });
}

/// Upload UTF-8 text into the current folder via sync workspace RPC (≤512 KiB).
pub fn upload(state: &mut State) {
    if is_busy() {
        return;
    }
    let name_raw = state.files_upload_name.text.trim().to_string();
    let body_text = state.files_upload_body.text.clone();
    if name_raw.is_empty() {
        state.files_status = "error: upload name is empty".into();
        return;
    }
    let name = if state.files_prefix.is_empty() {
        name_raw
    } else {
        format!("{}/{}", state.files_prefix.trim_matches('/'), name_raw)
    };
    let agent_id = match state.agents.get(state.agent_index) {
        Some(agent) => agent.id.clone(),
        None => {
            state.files_status = "error: no agent selected".into();
            return;
        }
    };
    let endpoint = match parse_worker_url(&state.worker_url) {
        Ok(endpoint) => endpoint,
        Err(message) => {
            state.files_status = format!("error url: {message}");
            return;
        }
    };
    let team_id = state.team_id.clone();
    let prefix = state.files_prefix.clone();
    set_busy(true);
    state.files_status = format!("Writing {name}…");
    std::thread::spawn(move || {
        let payload = serde_json::json!({
            "agentId": agent_id,
            "name": name,
            "text": body_text,
            "teamId": team_id,
        });
        match http_json(
            &endpoint,
            "POST",
            "/v1/workspace/files",
            Some(payload.to_string()),
        ) {
            Ok(raw) => match serde_json::from_str::<WriteResponse>(&raw) {
                Ok(body) => note(FileNote::Uploaded {
                    name: if body.name.is_empty() {
                        name
                    } else {
                        body.name
                    },
                    size: body.size,
                    prefix,
                }),
                Err(err) => note(FileNote::Failed(err.to_string())),
            },
            Err(err) => note(FileNote::Failed(err)),
        }
    });
}

fn list(state: &mut State, prefix: String) {
    if is_busy() {
        return;
    }
    let agent_id = match state.agents.get(state.agent_index) {
        Some(agent) => agent.id.clone(),
        None => {
            state.files_status = "error: no agent selected".into();
            return;
        }
    };
    let endpoint = match parse_worker_url(&state.worker_url) {
        Ok(endpoint) => endpoint,
        Err(message) => {
            state.files_status = format!("error url: {message}");
            return;
        }
    };
    let team_id = state.team_id.clone();
    set_busy(true);
    state.files_status = if prefix.is_empty() {
        "Listing workspace…".into()
    } else {
        format!("Listing {prefix}/…")
    };
    std::thread::spawn(move || {
        let mut path = format!(
            "/v1/workspace/files?agentId={}&teamId={}",
            url_encode(&agent_id),
            url_encode(&team_id),
        );
        if !prefix.is_empty() {
            path.push_str("&prefix=");
            path.push_str(&url_encode(&prefix));
        }
        match http_json(&endpoint, "GET", &path, None) {
            Ok(raw) => match serde_json::from_str::<ListResponse>(&raw) {
                Ok(body) => note(FileNote::List {
                    items: body
                        .items
                        .into_iter()
                        .map(|item| FileEntry {
                            name: item.name,
                            size: item.size,
                            kind: if item.kind.is_empty() {
                                "file".into()
                            } else {
                                item.kind
                            },
                        })
                        .collect(),
                    prefix,
                }),
                Err(err) => note(FileNote::Failed(err.to_string())),
            },
            Err(err) => note(FileNote::Failed(err)),
        }
    });
}

fn parent_prefix(prefix: &str) -> String {
    let trimmed = prefix.trim_matches('/');
    if trimmed.is_empty() {
        return String::new();
    }
    match trimmed.rsplit_once('/') {
        Some((parent, _)) => parent.to_string(),
        None => String::new(),
    }
}

fn is_busy() -> bool {
    FILES.lock().map(|inbox| inbox.busy).unwrap_or(true)
}

fn set_busy(busy: bool) {
    if let Ok(mut inbox) = FILES.lock() {
        inbox.busy = busy;
    }
}

fn note(item: FileNote) {
    let waker = match FILES.lock() {
        Ok(mut inbox) => {
            inbox.notes.push(item);
            inbox.waker.clone()
        }
        Err(_) => None,
    };
    if let Some(waker) = waker {
        waker();
    }
}

pub fn write_download(name: &str, bytes: &[u8]) -> Result<String, String> {
    let dir = download_dir()?;
    let file_name = save_basename(name);
    if file_name.is_empty() || file_name == "." || file_name == ".." {
        return Err("invalid file name".into());
    }
    let path = dir.join(&file_name);
    fs::write(&path, bytes).map_err(|err| err.to_string())?;
    Ok(path.to_string_lossy().into_owned())
}

fn download_dir() -> Result<PathBuf, String> {
    let mut candidates = Vec::new();
    if let Ok(dir) = std::env::var("BOTBOX_DOWNLOAD_DIR") {
        let trimmed = dir.trim();
        if !trimmed.is_empty() {
            candidates.push(PathBuf::from(trimmed));
        }
    }
    if let Ok(home) = std::env::var("USERPROFILE").or_else(|_| std::env::var("HOME")) {
        candidates.push(PathBuf::from(home).join("BotBox").join("Downloads"));
    }
    #[cfg(target_os = "android")]
    {
        candidates.push(PathBuf::from("/data/data/dev.botbox.app/files/downloads"));
    }
    candidates.push(std::env::temp_dir().join("botbox-downloads"));
    for dir in candidates {
        if fs::create_dir_all(&dir).is_ok() {
            return Ok(dir);
        }
    }
    Err("could not create download directory".into())
}

fn save_basename(name: &str) -> String {
    name.replace('\\', "/")
        .rsplit('/')
        .next()
        .unwrap_or("download.bin")
        .to_string()
}

fn file_url(path: &str) -> String {
    let normalized = path.replace('\\', "/");
    if normalized.starts_with('/') {
        format!("file://{normalized}")
    } else {
        format!("file:///{normalized}")
    }
}

fn decode_base64(input: &str) -> Result<Vec<u8>, String> {
    fn val(byte: u8) -> Result<u8, String> {
        match byte {
            b'A'..=b'Z' => Ok(byte - b'A'),
            b'a'..=b'z' => Ok(byte - b'a' + 26),
            b'0'..=b'9' => Ok(byte - b'0' + 52),
            b'+' => Ok(62),
            b'/' => Ok(63),
            _ => Err("invalid base64".into()),
        }
    }
    let cleaned: Vec<u8> = input
        .bytes()
        .filter(|byte| !byte.is_ascii_whitespace())
        .collect();
    if cleaned.len() % 4 != 0 {
        return Err("invalid base64".into());
    }
    let mut out = Vec::with_capacity(cleaned.len() / 4 * 3);
    for chunk in cleaned.chunks(4) {
        let pad = chunk.iter().filter(|&&byte| byte == b'=').count();
        let a = val(chunk[0])?;
        let b = val(chunk[1])?;
        let c = if chunk[2] == b'=' { 0 } else { val(chunk[2])? };
        let d = if chunk[3] == b'=' { 0 } else { val(chunk[3])? };
        out.push((a << 2) | (b >> 4));
        if pad < 2 {
            out.push((b << 4) | (c >> 2));
        }
        if pad < 1 {
            out.push((c << 6) | d);
        }
    }
    Ok(out)
}

fn url_encode(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for byte in value.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(byte as char);
            }
            b'/' => out.push_str("%2F"),
            _ => out.push_str(&format!("%{byte:02X}")),
        }
    }
    out
}

fn http_json(
    endpoint: &WorkerEndpoint,
    method: &str,
    path: &str,
    body: Option<String>,
) -> Result<String, String> {
    let addr = format!("{}:{}", endpoint.host, endpoint.port);
    let mut targets = addr.to_socket_addrs().map_err(|err| err.to_string())?;
    let target = targets.next().ok_or("worker address did not resolve")?;
    let mut stream = TcpStream::connect_timeout(&target, Duration::from_secs(3))
        .map_err(|err| err.to_string())?;
    stream
        .set_read_timeout(Some(Duration::from_secs(20)))
        .map_err(|err| err.to_string())?;
    stream
        .set_write_timeout(Some(Duration::from_secs(5)))
        .map_err(|err| err.to_string())?;

    let host_header = format!("{}:{}", endpoint.host, endpoint.port);
    let payload = body.unwrap_or_default();
    let header = if payload.is_empty() {
        format!(
            "{method} {path} HTTP/1.1\r\nHost: {host_header}\r\nAccept: application/json\r\nConnection: close\r\n\r\n",
        )
    } else {
        format!(
            "{method} {path} HTTP/1.1\r\nHost: {host_header}\r\nAccept: application/json\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
            payload.len(),
        )
    };
    stream
        .write_all(header.as_bytes())
        .map_err(|err| err.to_string())?;
    if !payload.is_empty() {
        stream
            .write_all(payload.as_bytes())
            .map_err(|err| err.to_string())?;
    }

    let mut raw = Vec::new();
    loop {
        let mut buf = [0u8; 4096];
        match stream.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => raw.extend_from_slice(&buf[..n]),
            Err(err)
                if err.kind() == std::io::ErrorKind::WouldBlock
                    || err.kind() == std::io::ErrorKind::TimedOut =>
            {
                break;
            }
            Err(err) => return Err(err.to_string()),
        }
        if raw.len() > 2_000_000 {
            return Err("files response too large".into());
        }
    }

    let header_end = raw
        .windows(4)
        .position(|window| window == b"\r\n\r\n")
        .ok_or("files response had no headers")?;
    let header_text = String::from_utf8_lossy(&raw[..header_end]).to_string();
    let status_line = header_text.lines().next().unwrap_or("");
    let status_ok = status_line.contains(" 200 ")
        || status_line.ends_with(" 200")
        || status_line.contains(" 201 ")
        || status_line.ends_with(" 201");
    if !status_ok {
        let body = String::from_utf8_lossy(&raw[header_end + 4..]);
        if let Ok(err) = serde_json::from_str::<serde_json::Value>(&body) {
            if let Some(message) = err.get("error").and_then(|v| v.as_str()) {
                return Err(message.to_string());
            }
        }
        return Err(format!("worker HTTP {status_line}"));
    }
    String::from_utf8(raw[header_end + 4..].to_vec()).map_err(|err| err.to_string())
}

#[cfg(test)]
mod tests {
    use super::{decode_base64, file_url, parent_prefix, save_basename};

    #[test]
    fn parent_prefix_walks_up() {
        assert_eq!(parent_prefix(""), "");
        assert_eq!(parent_prefix("nested"), "");
        assert_eq!(parent_prefix("nested/deep"), "nested");
    }

    #[test]
    fn decode_base64_round_trips_png_magic() {
        let png = [0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a];
        assert_eq!(decode_base64("iVBORw0KGgo=").unwrap(), png);
    }

    #[test]
    fn save_basename_keeps_last_segment() {
        assert_eq!(save_basename("nested/shot.png"), "shot.png");
        assert_eq!(save_basename("notes.txt"), "notes.txt");
    }

    #[test]
    fn file_url_keeps_windows_drive_paths() {
        assert_eq!(file_url("/tmp/a.png"), "file:///tmp/a.png");
        assert_eq!(file_url("C:/BotBox/a.png"), "file:///C:/BotBox/a.png");
    }
}
