//! Agent-to-agent messages over the worker (`GET`/`POST /v1/messages`).
//!
//! The worker persists to D1 and broadcasts `agent_msg` to WS clients. The shell
//! applies those live events and still lists on drawer open / reconnect.

use std::io::{Read, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::sync::Mutex;
use std::time::Duration;

use rune::Waker;
use serde::Deserialize;

use crate::State;
use crate::stream::{WorkerEndpoint, parse_worker_url};

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MessageEntry {
    pub message_id: String,
    pub from_agent_id: String,
    pub to_agent_id: String,
    pub body: String,
    pub created_at: String,
}

impl MessageEntry {
    pub fn line(&self) -> String {
        format!(
            "{} → {}: {}",
            self.from_agent_id, self.to_agent_id, self.body
        )
    }
}

#[derive(Deserialize)]
struct MessageDto {
    #[serde(rename = "fromAgentId")]
    from_agent_id: String,
    #[serde(rename = "toAgentId")]
    to_agent_id: String,
    #[serde(rename = "messageId")]
    message_id: String,
    body: String,
    #[serde(rename = "createdAt")]
    created_at: String,
}

#[derive(Deserialize)]
struct MessagesResponse {
    #[serde(default)]
    messages: Vec<MessageDto>,
}

enum MessageNote {
    Listed(Vec<MessageEntry>),
    Sent(Box<MessageEntry>),
    Failed(String),
}

struct MessagesInbox {
    notes: Vec<MessageNote>,
    waker: Option<Waker>,
    busy: bool,
}

static MESSAGES: Mutex<MessagesInbox> = Mutex::new(MessagesInbox {
    notes: Vec::new(),
    waker: None,
    busy: false,
});

pub fn install_waker(waker: Waker) {
    if let Ok(mut inbox) = MESSAGES.lock() {
        inbox.waker = Some(waker);
    }
}

pub fn poll(state: &mut State) -> bool {
    let notes = match MESSAGES.lock() {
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
            MessageNote::Listed(items) => {
                state.messages_items = items;
                state.messages_status = format!("{} message(s)", state.messages_items.len());
            }
            MessageNote::Sent(entry) => {
                if !state
                    .messages_items
                    .iter()
                    .any(|item| item.message_id == entry.message_id)
                {
                    state.messages_items.insert(0, *entry);
                }
                state.messages_body = rune::TextEdit::new("");
                state.messages_status = "Sent".into();
            }
            MessageNote::Failed(message) => {
                state.messages_status = format!("error messages: {message}");
            }
        }
    }
    true
}

/// Default From = selected agent, To = the other agent in the strip.
/// Falls back to free ids (`agent_1`/`agent_2`) when the strip is short.
pub fn seed_form(state: &mut State) {
    let from = state
        .agents
        .get(state.agent_index)
        .map(|agent| agent.id.clone())
        .unwrap_or_else(|| "agent_1".into());
    let to = state
        .agents
        .iter()
        .find(|agent| agent.id != from)
        .map(|agent| agent.id.clone())
        .unwrap_or_else(|| {
            if from == "agent_1" {
                "agent_2".into()
            } else {
                "agent_1".into()
            }
        });
    state.messages_from = rune::TextEdit::new(from);
    state.messages_to = rune::TextEdit::new(to);
}

pub fn refresh(state: &mut State) {
    if is_busy() {
        return;
    }
    let endpoint = match parse_worker_url(&state.worker_url) {
        Ok(endpoint) => endpoint,
        Err(message) => {
            state.messages_status = format!("error messages: {message}");
            return;
        }
    };
    let agent_id = state
        .agents
        .get(state.agent_index)
        .map(|agent| agent.id.clone())
        .unwrap_or_else(|| "agent_1".into());
    let team_id = state.team_id.clone();
    set_busy(true);
    state.messages_status = "Loading…".into();
    std::thread::spawn(move || {
        let path = format!(
            "/v1/messages?agentId={}&teamId={}&limit=50",
            url_encode(&agent_id),
            url_encode(&team_id)
        );
        match http_json(&endpoint, "GET", &path, None) {
            Ok(raw) => match parse_messages_response(&raw) {
                Ok(items) => note(MessageNote::Listed(items)),
                Err(err) => note(MessageNote::Failed(err)),
            },
            Err(err) => note(MessageNote::Failed(err)),
        }
    });
}

pub fn send(state: &mut State) {
    let from = state.messages_from.text.trim().to_string();
    let to = state.messages_to.text.trim().to_string();
    let body_text = state.messages_body.text.trim().to_string();
    if from.is_empty() || to.is_empty() || body_text.is_empty() {
        state.messages_status = "error messages: set from, to, and body before sending".into();
        return;
    }
    if is_busy() {
        return;
    }
    let endpoint = match parse_worker_url(&state.worker_url) {
        Ok(endpoint) => endpoint,
        Err(message) => {
            state.messages_status = format!("error messages: {message}");
            return;
        }
    };
    let payload = serde_json::json!({
        "fromAgentId": from,
        "toAgentId": to,
        "body": body_text,
        "teamId": state.team_id,
    })
    .to_string();
    set_busy(true);
    state.messages_status = "Sending…".into();
    std::thread::spawn(move || {
        match http_json(&endpoint, "POST", "/v1/messages", Some(payload.as_bytes())) {
            Ok(raw) => match parse_message_event(&raw) {
                Ok(entry) => note(MessageNote::Sent(Box::new(entry))),
                Err(err) => note(MessageNote::Failed(err)),
            },
            Err(err) => note(MessageNote::Failed(err)),
        }
    });
}

fn parse_messages_response(raw: &str) -> Result<Vec<MessageEntry>, String> {
    let parsed: MessagesResponse = serde_json::from_str(raw).map_err(|err| err.to_string())?;
    Ok(parsed
        .messages
        .into_iter()
        .map(|dto| MessageEntry {
            message_id: dto.message_id,
            from_agent_id: dto.from_agent_id,
            to_agent_id: dto.to_agent_id,
            body: dto.body,
            created_at: dto.created_at,
        })
        .collect())
}

fn parse_message_event(raw: &str) -> Result<MessageEntry, String> {
    let dto: MessageDto = serde_json::from_str(raw).map_err(|err| err.to_string())?;
    Ok(MessageEntry {
        message_id: dto.message_id,
        from_agent_id: dto.from_agent_id,
        to_agent_id: dto.to_agent_id,
        body: dto.body,
        created_at: dto.created_at,
    })
}

fn is_busy() -> bool {
    MESSAGES.lock().map(|inbox| inbox.busy).unwrap_or(true)
}

fn set_busy(busy: bool) {
    if let Ok(mut inbox) = MESSAGES.lock() {
        inbox.busy = busy;
    }
}

fn note(item: MessageNote) {
    let waker = match MESSAGES.lock() {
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
            return Err("messages response too large".into());
        }
    }

    let header_end = raw
        .windows(4)
        .position(|window| window == b"\r\n\r\n")
        .ok_or("messages response had no headers")?;
    let header_text = String::from_utf8_lossy(&raw[..header_end]).to_string();
    let status_line = header_text.lines().next().unwrap_or("");
    let status_ok = status_line.contains(" 200 ")
        || status_line.ends_with(" 200")
        || status_line.contains(" 201 ")
        || status_line.ends_with(" 201")
        || status_line.contains(" 202 ")
        || status_line.ends_with(" 202");
    if !status_ok {
        return Err(format!("worker HTTP {status_line}"));
    }
    let body_bytes = &raw[header_end + 4..];
    String::from_utf8(body_bytes.to_vec()).map_err(|err| err.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn seed_form_defaults_selected_to_other_agent() {
        let mut state = State::default();
        seed_form(&mut state);
        assert_eq!(state.messages_from.text, "agent_1");
        assert_eq!(state.messages_to.text, "agent_2");

        state.agent_index = 1;
        seed_form(&mut state);
        assert_eq!(state.messages_from.text, "agent_2");
        assert_eq!(state.messages_to.text, "agent_1");
    }

    #[test]
    fn send_refuses_empty_fields() {
        let mut state = State::default();
        state.messages_from = rune::TextEdit::new("");
        state.messages_to = rune::TextEdit::new("agent_2");
        state.messages_body = rune::TextEdit::new("hi");
        send(&mut state);
        assert!(state.messages_status.contains("error messages"));

        state.messages_from = rune::TextEdit::new("agent_1");
        state.messages_body = rune::TextEdit::new("");
        send(&mut state);
        assert!(state.messages_status.contains("error messages"));
    }

    #[test]
    fn parse_messages_response_maps_dtos() {
        let raw = r#"{"messages":[{"type":"agent_msg","fromAgentId":"agent_1","toAgentId":"agent_2","messageId":"msg_1","body":"hi","createdAt":"2026-12-16T00:00:00.000Z"}]}"#;
        let items = parse_messages_response(raw).unwrap();
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].line(), "agent_1 → agent_2: hi");
    }

    #[test]
    fn parse_message_event_maps_sent_event() {
        let raw = r#"{"type":"agent_msg","fromAgentId":"agent_1","toAgentId":"agent_2","messageId":"msg_9","body":"sent","createdAt":"2026-12-16T00:00:00.000Z"}"#;
        let entry = parse_message_event(raw).unwrap();
        assert_eq!(entry.message_id, "msg_9");
        assert_eq!(entry.body, "sent");
    }
}
