//! Persisted chat sessions over the worker (`GET /v1/sessions`, `DELETE /v1/sessions/:id`).
//!
//! A session appears in the list only after its first turn is stored in D1.

use std::io::{Read, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::sync::Mutex;
use std::time::Duration;

use rune::Waker;
use serde::Deserialize;

use crate::State;
use crate::stream::{WorkerEndpoint, parse_worker_url};

const PREVIEW_MAX: usize = 72;
const SESSION_LIST_LIMIT: usize = 50;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SessionEntry {
    pub session_id: String,
    pub agent_id: String,
    pub team_id: String,
    pub turn_count: u32,
    pub preview: String,
    pub started_at: String,
    pub last_activity_at: String,
}

impl SessionEntry {
    pub fn line(&self, active: bool) -> String {
        let preview = if self.preview.trim().is_empty() {
            "(no user text)".to_string()
        } else {
            truncate_preview(&self.preview)
        };
        let mark = if active { " · current" } else { "" };
        format!("{preview} · {} turn(s){mark}", self.turn_count)
    }
}

#[derive(Deserialize)]
struct SessionDto {
    #[serde(rename = "sessionId")]
    session_id: String,
    #[serde(rename = "agentId", default)]
    agent_id: String,
    #[serde(rename = "teamId", default)]
    team_id: String,
    #[serde(rename = "turnCount", default)]
    turn_count: u32,
    #[serde(default)]
    preview: String,
    #[serde(rename = "startedAt", default)]
    started_at: String,
    #[serde(rename = "lastActivityAt", default)]
    last_activity_at: String,
}

#[derive(Deserialize)]
struct SessionsResponse {
    #[serde(default)]
    items: Vec<SessionDto>,
}

enum SessionNote {
    Listed(Vec<SessionEntry>),
    Deleted { session_id: String },
    Failed(String),
}

struct SessionsInbox {
    notes: Vec<SessionNote>,
    waker: Option<Waker>,
    busy: bool,
}

static SESSIONS: Mutex<SessionsInbox> = Mutex::new(SessionsInbox {
    notes: Vec::new(),
    waker: None,
    busy: false,
});

pub fn install_waker(waker: Waker) {
    if let Ok(mut inbox) = SESSIONS.lock() {
        inbox.waker = Some(waker);
    }
}

pub fn poll(state: &mut State) -> bool {
    let notes = match SESSIONS.lock() {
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
            SessionNote::Listed(items) => {
                state.sessions_items = items;
                state.sessions_status = if state.sessions_items.is_empty() {
                    "No saved sessions yet. Send a message to persist a chat.".into()
                } else {
                    format!("{} session(s)", state.sessions_items.len())
                };
            }
            SessionNote::Deleted { session_id } => {
                state
                    .sessions_items
                    .retain(|item| item.session_id != session_id);
                apply_deleted_session(state, &session_id);
                state.sessions_status = if state.sessions_items.is_empty() {
                    "No saved sessions yet. Send a message to persist a chat.".into()
                } else {
                    format!("{} session(s)", state.sessions_items.len())
                };
            }
            SessionNote::Failed(message) => {
                state.sessions_status = format!("error sessions: {message}");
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
            state.sessions_status = format!("error sessions: {message}");
            return;
        }
    };
    let agent_id = selected_agent_id(state);
    let team_id = state.team_id.clone();
    set_busy(true);
    state.sessions_status = "Loading…".into();
    std::thread::spawn(move || {
        let path = format!(
            "/v1/sessions?agentId={}&teamId={}&limit={SESSION_LIST_LIMIT}",
            url_encode(&agent_id),
            url_encode(&team_id)
        );
        match http_json(&endpoint, "GET", &path, None) {
            Ok(raw) => match parse_sessions_response(&raw) {
                Ok(items) => note(SessionNote::Listed(items)),
                Err(err) => note(SessionNote::Failed(err)),
            },
            Err(err) => note(SessionNote::Failed(err)),
        }
    });
}

pub fn open(state: &mut State, session_id: String) {
    if session_id.trim().is_empty() {
        return;
    }
    crate::stream::switch_session(state, session_id);
    state.sessions_open = false;
}

pub fn delete(state: &mut State, session_id: String) {
    let session_id = session_id.trim().to_string();
    if session_id.is_empty() || is_busy() {
        return;
    }
    let endpoint = match parse_worker_url(&state.worker_url) {
        Ok(endpoint) => endpoint,
        Err(message) => {
            state.sessions_status = format!("error sessions: {message}");
            return;
        }
    };
    set_busy(true);
    state.sessions_status = "Deleting…".into();
    std::thread::spawn(move || {
        let path = format!("/v1/sessions/{}", url_encode(&session_id));
        match http_json(&endpoint, "DELETE", &path, None) {
            Ok(_) => note(SessionNote::Deleted { session_id }),
            Err(err) => note(SessionNote::Failed(err)),
        }
    });
}

/// After a successful delete, drop the active transcript when that session is gone.
pub fn apply_deleted_session(state: &mut State, session_id: &str) {
    if state.session_id != session_id {
        return;
    }
    let agent_id = selected_agent_id(state);
    state.session_id = format!("ses_{agent_id}");
    state.chat_history.clear();
    state.turn_assistant.clear();
    state.stream.clear();
    state.streaming = false;
    crate::stream::resume_session(state);
}

pub fn parse_sessions_response(raw: &str) -> Result<Vec<SessionEntry>, String> {
    let parsed: SessionsResponse = serde_json::from_str(raw).map_err(|err| err.to_string())?;
    Ok(parsed
        .items
        .into_iter()
        .filter(|dto| !dto.session_id.trim().is_empty())
        .map(|dto| SessionEntry {
            session_id: dto.session_id,
            agent_id: dto.agent_id,
            team_id: dto.team_id,
            turn_count: dto.turn_count,
            preview: dto.preview,
            started_at: dto.started_at,
            last_activity_at: dto.last_activity_at,
        })
        .collect())
}

fn selected_agent_id(state: &State) -> String {
    state
        .agents
        .get(state.agent_index)
        .map(|agent| agent.id.clone())
        .unwrap_or_else(|| "agent_1".into())
}

fn truncate_preview(text: &str) -> String {
    let trimmed = text.trim().replace('\n', " ");
    if trimmed.chars().count() <= PREVIEW_MAX {
        return trimmed;
    }
    let mut out: String = trimmed
        .chars()
        .take(PREVIEW_MAX.saturating_sub(1))
        .collect();
    out.push('…');
    out
}

fn is_busy() -> bool {
    SESSIONS.lock().map(|inbox| inbox.busy).unwrap_or(true)
}

fn set_busy(busy: bool) {
    if let Ok(mut inbox) = SESSIONS.lock() {
        inbox.busy = busy;
    }
}

fn note(item: SessionNote) {
    let waker = match SESSIONS.lock() {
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

fn url_encode(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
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
            return Err("sessions response too large".into());
        }
    }

    let header_end = raw
        .windows(4)
        .position(|window| window == b"\r\n\r\n")
        .ok_or("sessions response had no headers")?;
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
    String::from_utf8(body_bytes.to_vec()).map_err(|err| err.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ChatTurn;

    #[test]
    fn parse_sessions_response_keeps_preview_and_counts() {
        let items = parse_sessions_response(
            r#"{"items":[{"sessionId":"ses_agent_1","agentId":"agent_1","teamId":"global","turnCount":2,"preview":"hello","startedAt":"2026-12-31T00:00:00.000Z","lastActivityAt":"2026-12-31T00:01:00.000Z"}]}"#,
        )
        .unwrap();
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].session_id, "ses_agent_1");
        assert_eq!(items[0].preview, "hello");
        assert_eq!(items[0].turn_count, 2);
        assert!(items[0].line(true).contains("current"));
    }

    #[test]
    fn delete_active_session_falls_back_to_default() {
        let mut state = State::default();
        state.worker_url = "http://example.com".into();
        state.session_id = "ses_agent_1_99".into();
        state.stream = "You: hi\n".into();
        state.chat_history.push(ChatTurn {
            role: "user".into(),
            content: "hi".into(),
        });
        apply_deleted_session(&mut state, "ses_agent_1_99");
        assert_eq!(state.session_id, "ses_agent_1");
        assert!(state.stream.is_empty());
        assert!(state.chat_history.is_empty());
    }

    #[test]
    fn delete_other_session_keeps_active_transcript() {
        let mut state = State::default();
        state.worker_url = "http://example.com".into();
        state.session_id = "ses_agent_1".into();
        state.stream = "You: keep\n".into();
        apply_deleted_session(&mut state, "ses_agent_1_other");
        assert_eq!(state.session_id, "ses_agent_1");
        assert_eq!(state.stream, "You: keep\n");
    }
}
