//! Provider API key settings. Values are sent to the worker and never redisplayed.

use std::io::{Read, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::sync::Mutex;
use std::time::Duration;

use rune::{TextEdit, Waker};
use serde::Deserialize;

use crate::stream::{friendly_worker_error, parse_worker_url, WorkerEndpoint};
use crate::State;

pub const SECRET_NAMES: [&str; 5] = [
    "OPENAI_API_KEY",
    "KILO_API_KEY",
    "GEMINI_API_KEY",
    "XAI_API_KEY",
    "CUSTOM_API_KEY",
];

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SecretStatus {
    pub name: String,
    pub set: bool,
}

#[derive(Deserialize)]
struct SecretDto {
    name: String,
    set: bool,
}

#[derive(Deserialize)]
struct ListResponse {
    items: Vec<SecretDto>,
}

enum SettingsNote {
    List(Vec<SecretStatus>),
    Saved(String),
    Failed(String),
}

struct SettingsInbox {
    notes: Vec<SettingsNote>,
    waker: Option<Waker>,
    busy: bool,
}

static SETTINGS: Mutex<SettingsInbox> = Mutex::new(SettingsInbox {
    notes: Vec::new(),
    waker: None,
    busy: false,
});

pub fn install_waker(waker: Waker) {
    if let Ok(mut inbox) = SETTINGS.lock() {
        inbox.waker = Some(waker);
    }
}

pub fn poll(state: &mut State) -> bool {
    let notes = match SETTINGS.lock() {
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
    for note in notes {
        match note {
            SettingsNote::List(items) => {
                state.secret_status = items;
                state.settings_status = "Keys stay on the worker. Saved values are never shown.".into();
            }
            SettingsNote::Saved(name) => {
                if let Some(item) = state.secret_status.iter_mut().find(|row| row.name == name) {
                    item.set = true;
                } else {
                    state.secret_status.push(SecretStatus {
                        name: name.clone(),
                        set: true,
                    });
                }
                clear_secret_edit(state, &name);
                state.settings_status = format!("{name} saved");
            }
            SettingsNote::Failed(message) => {
                state.settings_status = message;
            }
        }
    }
    true
}

pub fn refresh(state: &mut State) {
    if is_busy() {
        return;
    }
    let endpoint = match parse_worker_url(&state.worker_url) {
        Ok(endpoint) => endpoint,
        Err(message) => {
            state.settings_status = format!("error url: {message}");
            return;
        }
    };
    let worker_url = state.worker_url.clone();
    set_busy(true);
    state.settings_status = "Loading key status…".into();
    std::thread::spawn(move || match http_json(&endpoint, "GET", "/v1/secrets", None) {
        Ok(raw) => match serde_json::from_str::<ListResponse>(&raw) {
            Ok(body) => note(SettingsNote::List(
                body.items
                    .into_iter()
                    .map(|item| SecretStatus {
                        name: item.name,
                        set: item.set,
                    })
                    .collect(),
            )),
            Err(err) => note(SettingsNote::Failed(err.to_string())),
        },
        Err(err) => note(SettingsNote::Failed(friendly_worker_error(&worker_url, &err))),
    });
}

pub fn save(state: &mut State, name: &str) {
    if is_busy() {
        return;
    }
    let value = secret_edit(state, name).text.trim().to_string();
    if value.is_empty() {
        state.settings_status = format!("{name} unchanged");
        return;
    }
    let endpoint = match parse_worker_url(&state.worker_url) {
        Ok(endpoint) => endpoint,
        Err(message) => {
            state.settings_status = format!("error url: {message}");
            return;
        }
    };
    let worker_url = state.worker_url.clone();
    let secret_name = name.to_string();
    let body = serde_json::json!({ "name": secret_name, "value": value }).to_string();
    set_busy(true);
    state.settings_status = format!("Saving {secret_name}…");
    std::thread::spawn(move || {
        match http_json(&endpoint, "PUT", "/v1/secrets", Some(body.as_bytes())) {
            Ok(_) => note(SettingsNote::Saved(secret_name)),
            Err(err) => note(SettingsNote::Failed(friendly_worker_error(&worker_url, &err))),
        }
    });
}

pub fn secret_is_set(state: &State, name: &str) -> bool {
    state
        .secret_status
        .iter()
        .any(|item| item.name == name && item.set)
}

pub fn provider_secret_name(state: &State) -> Option<&'static str> {
    match state.provider {
        0 => Some("OPENAI_API_KEY"),
        1 => Some("KILO_API_KEY"),
        2 => Some("GEMINI_API_KEY"),
        3 => Some("XAI_API_KEY"),
        6 => Some("CUSTOM_API_KEY"),
        _ => None,
    }
}

pub fn secret_edit<'a>(state: &'a mut State, name: &str) -> &'a mut TextEdit {
    match name {
        "KILO_API_KEY" => &mut state.secret_kilo,
        "GEMINI_API_KEY" => &mut state.secret_gemini,
        "XAI_API_KEY" => &mut state.secret_xai,
        "CUSTOM_API_KEY" => &mut state.secret_custom,
        _ => &mut state.secret_openai,
    }
}

pub fn secret_edit_ref<'a>(state: &'a State, name: &str) -> &'a TextEdit {
    match name {
        "KILO_API_KEY" => &state.secret_kilo,
        "GEMINI_API_KEY" => &state.secret_gemini,
        "XAI_API_KEY" => &state.secret_xai,
        "CUSTOM_API_KEY" => &state.secret_custom,
        _ => &state.secret_openai,
    }
}

fn clear_secret_edit(state: &mut State, name: &str) {
    *secret_edit(state, name) = TextEdit::new("");
}

fn is_busy() -> bool {
    SETTINGS.lock().map(|inbox| inbox.busy).unwrap_or(true)
}

fn set_busy(busy: bool) {
    if let Ok(mut inbox) = SETTINGS.lock() {
        inbox.busy = busy;
    }
}

fn note(item: SettingsNote) {
    let waker = match SETTINGS.lock() {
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

fn http_json(
    endpoint: &WorkerEndpoint,
    method: &str,
    path: &str,
    body: Option<&[u8]>,
) -> Result<String, String> {
    let addr = format!("{}:{}", endpoint.host, endpoint.port);
    let mut targets = addr.to_socket_addrs().map_err(|err| err.to_string())?;
    let target = targets.next().ok_or("worker address did not resolve")?;
    let mut stream =
        TcpStream::connect_timeout(&target, Duration::from_secs(3)).map_err(|err| err.to_string())?;
    stream
        .set_read_timeout(Some(Duration::from_secs(10)))
        .map_err(|err| err.to_string())?;
    stream
        .set_write_timeout(Some(Duration::from_secs(5)))
        .map_err(|err| err.to_string())?;
    let host_header = format!("{}:{}", endpoint.host, endpoint.port);
    let header = if let Some(bytes) = body {
        format!(
            "{method} {path} HTTP/1.1\r\nHost: {host_header}\r\nContent-Type: application/json\r\nAccept: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
            bytes.len()
        )
    } else {
        format!(
            "{method} {path} HTTP/1.1\r\nHost: {host_header}\r\nAccept: application/json\r\nConnection: close\r\n\r\n",
        )
    };
    stream
        .write_all(header.as_bytes())
        .map_err(|err| err.to_string())?;
    if let Some(bytes) = body {
        stream.write_all(bytes).map_err(|err| err.to_string())?;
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
        if raw.len() > 65_536 {
            return Err("secrets response too large".into());
        }
    }
    let header_end = raw
        .windows(4)
        .position(|window| window == b"\r\n\r\n")
        .ok_or("secrets response had no headers")?;
    let header_text = String::from_utf8_lossy(&raw[..header_end]).to_string();
    let status_line = header_text.lines().next().unwrap_or("");
    let status_ok = status_line.contains(" 200 ")
        || status_line.ends_with(" 200")
        || status_line.contains(" 201 ")
        || status_line.ends_with(" 201");
    if !status_ok {
        return Err(format!("worker HTTP {status_line}"));
    }
    String::from_utf8(raw[header_end + 4..].to_vec()).map_err(|err| err.to_string())
}
