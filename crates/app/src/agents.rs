//! Agent list + CRUD over `/v1/agents` and provider chips from `/v1/providers`.

use std::io::{Read, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::sync::Mutex;
use std::time::Duration;

use rune::Waker;
use serde::Deserialize;

use crate::stream::{parse_worker_url, WorkerEndpoint};
use crate::{AgentEntry, State};

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ProfileEntry {
    pub id: String,
    pub label: String,
}

#[derive(Deserialize)]
struct AgentDto {
    id: String,
    label: String,
    #[serde(rename = "providerProfileId")]
    provider_profile_id: String,
    #[serde(rename = "workspacePath", default)]
    workspace_path: String,
}

#[derive(Deserialize)]
struct AgentsResponse {
    items: Vec<AgentDto>,
}

#[derive(Deserialize)]
struct ProfileDto {
    id: String,
    label: String,
}

#[derive(Deserialize)]
struct ProfilesResponse {
    items: Vec<ProfileDto>,
}

enum AgentNote {
    Refreshed {
        agents: Vec<AgentEntry>,
        profiles: Vec<ProfileEntry>,
    },
    Created(AgentEntry),
    Updated(AgentEntry),
    Deleted(String),
    Failed(String),
}

struct AgentInbox {
    notes: Vec<AgentNote>,
    waker: Option<Waker>,
    busy: bool,
}

static AGENTS: Mutex<AgentInbox> = Mutex::new(AgentInbox {
    notes: Vec::new(),
    waker: None,
    busy: false,
});

pub fn install_waker(waker: Waker) {
    if let Ok(mut inbox) = AGENTS.lock() {
        inbox.waker = Some(waker);
    }
}

pub fn poll(state: &mut State) -> bool {
    let notes = match AGENTS.lock() {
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
            AgentNote::Refreshed { agents, profiles } => {
                if !agents.is_empty() {
                    let selected_id = state
                        .agents
                        .get(state.agent_index)
                        .map(|row| row.id.clone());
                    state.agents = agents;
                    state.agent_index = selected_id
                        .and_then(|id| state.agents.iter().position(|row| row.id == id))
                        .unwrap_or(0);
                }
                state.agent_profiles = profiles;
                sync_form(state);
                if state
                    .agent_profiles
                    .iter()
                    .all(|row| row.id != state.agent_edit_profile_id)
                {
                    if let Some(first) = state.agent_profiles.first() {
                        state.agent_edit_profile_id = first.id.clone();
                    }
                }
                state.agent_status = format!(
                    "{} agents · {} profiles",
                    state.agents.len(),
                    state.agent_profiles.len()
                );
            }
            AgentNote::Created(agent) => {
                if !state.agents.iter().any(|row| row.id == agent.id) {
                    state.agents.push(agent.clone());
                }
                if let Some(index) = state.agents.iter().position(|row| row.id == agent.id) {
                    state.agent_index = index;
                }
                state.agent_status = format!("Created {}", agent.label);
                sync_form(state);
            }
            AgentNote::Updated(agent) => {
                if let Some(row) = state.agents.iter_mut().find(|row| row.id == agent.id) {
                    *row = agent.clone();
                }
                state.agent_status = format!("Saved {}", agent.label);
                sync_form(state);
            }
            AgentNote::Deleted(id) => {
                let was_selected = state
                    .agents
                    .get(state.agent_index)
                    .map(|row| row.id.as_str())
                    == Some(id.as_str());
                state.agents.retain(|row| row.id != id);
                if state.agents.is_empty() {
                    state.agent_index = 0;
                } else if was_selected || state.agent_index >= state.agents.len() {
                    state.agent_index = state.agent_index.min(state.agents.len() - 1);
                }
                if was_selected && !state.agents.is_empty() && state.screen != 4 {
                    crate::stream::select_agent(state, state.agent_index);
                }
                state.agent_status = format!("Removed {id}");
                sync_form(state);
            }
            AgentNote::Failed(message) => {
                state.agent_status = format!("error: {message}");
            }
        }
    }
    true
}

pub fn sync_form(state: &mut State) {
    let Some(agent) = state.agents.get(state.agent_index).cloned() else {
        return;
    };
    state.agent_edit_label = rune::TextEdit::new(&agent.label);
    state.agent_edit_workspace = rune::TextEdit::new(&agent.workspace_path);
    state.agent_edit_profile_id = agent.provider_profile_id;
}

pub fn refresh(state: &mut State) {
    if is_busy() {
        return;
    }
    let endpoint = match parse_worker_url(&state.worker_url) {
        Ok(endpoint) => endpoint,
        Err(message) => {
            state.agent_status = format!("error url: {message}");
            return;
        }
    };
    set_busy(true);
    state.agent_status = "Loading agents…".into();
    std::thread::spawn(move || {
        let agents = match http_json(&endpoint, "GET", "/v1/agents", None) {
            Ok(raw) => match serde_json::from_str::<AgentsResponse>(&raw) {
                Ok(body) => body
                    .items
                    .into_iter()
                    .map(|item| AgentEntry {
                        id: item.id,
                        label: item.label,
                        provider_profile_id: item.provider_profile_id,
                        workspace_path: item.workspace_path,
                    })
                    .collect::<Vec<_>>(),
                Err(err) => {
                    note(AgentNote::Failed(err.to_string()));
                    return;
                }
            },
            Err(err) => {
                note(AgentNote::Failed(err));
                return;
            }
        };
        let profiles = match http_json(&endpoint, "GET", "/v1/providers", None) {
            Ok(raw) => match serde_json::from_str::<ProfilesResponse>(&raw) {
                Ok(body) => body
                    .items
                    .into_iter()
                    .map(|item| ProfileEntry {
                        id: item.id,
                        label: item.label,
                    })
                    .collect::<Vec<_>>(),
                Err(err) => {
                    note(AgentNote::Failed(err.to_string()));
                    return;
                }
            },
            Err(err) => {
                note(AgentNote::Failed(err));
                return;
            }
        };
        note(AgentNote::Refreshed { agents, profiles });
    });
}

pub fn create(state: &mut State) {
    if is_busy() {
        return;
    }
    let label = state.agent_edit_label.text.trim().to_string();
    let workspace = state.agent_edit_workspace.text.trim().to_string();
    let profile_id = state.agent_edit_profile_id.trim().to_string();
    if label.is_empty() {
        state.agent_status = "error: label required".into();
        return;
    }
    if profile_id.is_empty() {
        state.agent_status = "error: provider profile required".into();
        return;
    }
    let endpoint = match parse_worker_url(&state.worker_url) {
        Ok(endpoint) => endpoint,
        Err(message) => {
            state.agent_status = format!("error url: {message}");
            return;
        }
    };
    let payload = if workspace.is_empty() {
        format!(
            r#"{{"label":"{}","providerProfileId":"{}"}}"#,
            escape_json(&label),
            escape_json(&profile_id),
        )
    } else {
        format!(
            r#"{{"label":"{}","providerProfileId":"{}","workspacePath":"{}"}}"#,
            escape_json(&label),
            escape_json(&profile_id),
            escape_json(&workspace),
        )
    };
    set_busy(true);
    state.agent_status = "Creating…".into();
    std::thread::spawn(move || {
        match http_json(&endpoint, "POST", "/v1/agents", Some(payload.as_bytes())) {
            Ok(raw) => match serde_json::from_str::<AgentDto>(&raw) {
                Ok(item) => note(AgentNote::Created(AgentEntry {
                    id: item.id,
                    label: item.label,
                    provider_profile_id: item.provider_profile_id,
                    workspace_path: item.workspace_path,
                })),
                Err(err) => note(AgentNote::Failed(err.to_string())),
            },
            Err(err) => note(AgentNote::Failed(err)),
        }
    });
}

pub fn save(state: &mut State) {
    if is_busy() {
        return;
    }
    let Some(agent) = state.agents.get(state.agent_index).cloned() else {
        state.agent_status = "error: no agent selected".into();
        return;
    };
    let label = state.agent_edit_label.text.trim().to_string();
    let workspace = state.agent_edit_workspace.text.trim().to_string();
    let profile_id = state.agent_edit_profile_id.trim().to_string();
    if label.is_empty() {
        state.agent_status = "error: label required".into();
        return;
    }
    if profile_id.is_empty() {
        state.agent_status = "error: provider profile required".into();
        return;
    }
    if workspace.is_empty() {
        state.agent_status = "error: workspace path required".into();
        return;
    }
    let endpoint = match parse_worker_url(&state.worker_url) {
        Ok(endpoint) => endpoint,
        Err(message) => {
            state.agent_status = format!("error url: {message}");
            return;
        }
    };
    let payload = format!(
        r#"{{"label":"{}","providerProfileId":"{}","workspacePath":"{}"}}"#,
        escape_json(&label),
        escape_json(&profile_id),
        escape_json(&workspace),
    );
    let path = format!("/v1/agents/{}", encode_path_segment(&agent.id));
    set_busy(true);
    state.agent_status = "Saving…".into();
    std::thread::spawn(move || {
        match http_json(&endpoint, "PATCH", &path, Some(payload.as_bytes())) {
            Ok(raw) => match serde_json::from_str::<AgentDto>(&raw) {
                Ok(item) => note(AgentNote::Updated(AgentEntry {
                    id: item.id,
                    label: item.label,
                    provider_profile_id: item.provider_profile_id,
                    workspace_path: item.workspace_path,
                })),
                Err(err) => note(AgentNote::Failed(err.to_string())),
            },
            Err(err) => note(AgentNote::Failed(err)),
        }
    });
}

pub fn remove(state: &mut State) {
    if is_busy() {
        return;
    }
    if state.agents.len() <= 1 {
        state.agent_status = "error: keep at least one agent".into();
        return;
    }
    let Some(agent) = state.agents.get(state.agent_index).cloned() else {
        state.agent_status = "error: no agent selected".into();
        return;
    };
    let endpoint = match parse_worker_url(&state.worker_url) {
        Ok(endpoint) => endpoint,
        Err(message) => {
            state.agent_status = format!("error url: {message}");
            return;
        }
    };
    let path = format!("/v1/agents/{}", encode_path_segment(&agent.id));
    let id = agent.id.clone();
    set_busy(true);
    state.agent_status = format!("Removing {}…", agent.label);
    std::thread::spawn(move || {
        match http_json(&endpoint, "DELETE", &path, None) {
            Ok(_) => note(AgentNote::Deleted(id)),
            Err(err) => note(AgentNote::Failed(err)),
        }
    });
}

fn is_busy() -> bool {
    AGENTS.lock().map(|inbox| inbox.busy).unwrap_or(true)
}

fn set_busy(busy: bool) {
    if let Ok(mut inbox) = AGENTS.lock() {
        inbox.busy = busy;
    }
}

fn note(item: AgentNote) {
    let waker = match AGENTS.lock() {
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

fn escape_json(value: &str) -> String {
    let mut out = String::with_capacity(value.len() + 8);
    for ch in value.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if c.is_control() => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out
}

fn encode_path_segment(value: &str) -> String {
    let mut out = String::new();
    for byte in value.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(byte as char);
            }
            _ => out.push_str(&format!("%{byte:02X}")),
        }
    }
    out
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
    let mut stream = TcpStream::connect_timeout(&target, Duration::from_secs(3))
        .map_err(|err| err.to_string())?;
    stream
        .set_read_timeout(Some(Duration::from_secs(10)))
        .map_err(|err| err.to_string())?;
    stream
        .set_write_timeout(Some(Duration::from_secs(5)))
        .map_err(|err| err.to_string())?;

    let payload = body.unwrap_or(b"");
    let host_header = format!("{}:{}", endpoint.host, endpoint.port);
    let header = format!(
        "{method} {path} HTTP/1.1\r\nHost: {host_header}\r\nContent-Type: application/json\r\nAccept: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        payload.len()
    );
    stream
        .write_all(header.as_bytes())
        .map_err(|err| err.to_string())?;
    if !payload.is_empty() {
        stream.write_all(payload).map_err(|err| err.to_string())?;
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
        if raw.len() > 1_000_000 {
            return Err("agents response too large".into());
        }
    }

    let header_end = raw
        .windows(4)
        .position(|window| window == b"\r\n\r\n")
        .ok_or("agents response had no headers")?;
    let header_text = String::from_utf8_lossy(&raw[..header_end]).to_string();
    let status_line = header_text.lines().next().unwrap_or("");
    let status_ok = status_line.contains(" 200 ")
        || status_line.ends_with(" 200")
        || status_line.contains(" 201 ")
        || status_line.ends_with(" 201");
    if !status_ok {
        return Err(format!("worker HTTP {status_line}"));
    }
    let body_bytes = &raw[header_end + 4..];
    let chunked = header_text
        .to_ascii_lowercase()
        .contains("transfer-encoding: chunked");
    let body = if chunked {
        decode_chunked(body_bytes)?
    } else {
        body_bytes.to_vec()
    };
    String::from_utf8(body).map_err(|err| err.to_string())
}

fn decode_chunked(input: &[u8]) -> Result<Vec<u8>, String> {
    let mut buf = input.to_vec();
    let mut out = Vec::new();
    loop {
        let Some(line_end) = buf.windows(2).position(|pair| pair == b"\r\n") else {
            break;
        };
        let header = std::str::from_utf8(&buf[..line_end]).map_err(|_| "bad chunk size")?;
        let size_hex = header.split(';').next().unwrap_or("").trim();
        let size = usize::from_str_radix(size_hex, 16).map_err(|_| "bad chunk size")?;
        let header_len = line_end + 2;
        if size == 0 {
            break;
        }
        let total = header_len + size + 2;
        if buf.len() < total {
            break;
        }
        out.extend_from_slice(&buf[header_len..header_len + size]);
        buf.drain(..total);
    }
    Ok(out)
}
