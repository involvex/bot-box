//! Approval queue over the worker (`GET /v1/queues`, approve/reject).
//!
//! Live `queue_status` events arrive on `/v1/sessions/ws`. The list endpoint
//! reloads pending items after startup, team switch, screen change, and WS reconnect.

use std::io::{Read, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::sync::Mutex;
use std::time::Duration;

use rune::Waker;
use serde::Deserialize;

use crate::State;
use crate::stream::{WorkerEndpoint, parse_worker_url};

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct QueueItem {
    pub task_id: String,
    pub agent_id: String,
    pub status: String,
    pub detail: String,
}

impl QueueItem {
    pub fn line(&self) -> String {
        format!("{} · {} · {}", self.task_id, self.status, self.detail)
    }

    pub fn is_pending(&self) -> bool {
        self.status == "pending"
    }
}

#[derive(Deserialize)]
struct QueueTaskDto {
    #[serde(rename = "taskId")]
    task_id: String,
    #[serde(rename = "agentId", default)]
    agent_id: String,
    #[serde(default)]
    status: String,
    #[serde(default)]
    detail: String,
}

#[derive(Deserialize)]
struct QueueListResponse {
    #[serde(default)]
    items: Vec<QueueTaskDto>,
}

enum QueueNote {
    Listed(Vec<QueueItem>),
    Settled { task_id: String, status: String },
    Failed(String),
}

struct QueueInbox {
    notes: Vec<QueueNote>,
    waker: Option<Waker>,
    busy: bool,
}

static QUEUE: Mutex<QueueInbox> = Mutex::new(QueueInbox {
    notes: Vec::new(),
    waker: None,
    busy: false,
});

pub fn install_waker(waker: Waker) {
    if let Ok(mut inbox) = QUEUE.lock() {
        inbox.waker = Some(waker);
    }
}

pub fn poll(state: &mut State) -> bool {
    let notes = match QUEUE.lock() {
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
            QueueNote::Listed(items) => {
                let listed_ids: Vec<String> =
                    items.iter().map(|item| item.task_id.clone()).collect();
                let extras: Vec<QueueItem> = state
                    .queue_items
                    .iter()
                    .filter(|item| item.is_pending() && !listed_ids.contains(&item.task_id))
                    .cloned()
                    .collect();
                state.queue_items = items;
                state.queue_items.extend(extras);
                if state.queue_items.iter().any(|item| item.is_pending()) {
                    state.queue_open = true;
                }
            }
            QueueNote::Settled { task_id, status } => {
                if let Some(item) = state
                    .queue_items
                    .iter_mut()
                    .find(|item| item.task_id == task_id)
                {
                    item.status = status.clone();
                }
                state
                    .stream
                    .push_str(&format!("\nqueue {task_id} → {status}\n"));
            }
            QueueNote::Failed(message) => {
                state.status_line =
                    crate::stream::friendly_worker_error(&state.worker_url, &message);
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
        Err(_) => return,
    };
    let team_id = state.team_id.clone();
    set_busy(true);
    std::thread::spawn(move || {
        let path = format!("/v1/queues?status=pending&teamId={}", url_encode(&team_id));
        match http_json(&endpoint, "GET", &path, None) {
            Ok(raw) => match parse_queue_list(&raw) {
                Ok(items) => note(QueueNote::Listed(items)),
                Err(err) => note(QueueNote::Failed(err)),
            },
            Err(err) => note(QueueNote::Failed(err)),
        }
    });
}

pub fn select_team(state: &mut State, team_id: String) {
    if state.team_id == team_id {
        return;
    }
    state.team_id = team_id;
    state.queue_items.clear();
    refresh(state);
    crate::sessions::refresh(state);
}

pub fn approve(state: &mut State, task_id: String) {
    resolve(state, task_id, "approve");
}

pub fn reject(state: &mut State, task_id: String) {
    resolve(state, task_id, "reject");
}

fn resolve(state: &mut State, task_id: String, action: &'static str) {
    if is_busy() || task_id.is_empty() {
        return;
    }
    let endpoint = match parse_worker_url(&state.worker_url) {
        Ok(endpoint) => endpoint,
        Err(message) => {
            state.status_line = format!("error queue: {message}");
            return;
        }
    };
    set_busy(true);
    let path = format!("/v1/queues/{}/{action}", encode_path_segment(&task_id));
    let expected = if action == "approve" {
        "approved"
    } else {
        "rejected"
    }
    .to_string();
    let body = format!(r#"{{"teamId":"{}"}}"#, state.team_id);
    std::thread::spawn(
        move || match http_json(&endpoint, "POST", &path, Some(body.as_bytes())) {
            Ok(_) => note(QueueNote::Settled {
                task_id,
                status: expected,
            }),
            Err(err) => note(QueueNote::Failed(err)),
        },
    );
}

fn parse_queue_list(raw: &str) -> Result<Vec<QueueItem>, String> {
    let parsed: QueueListResponse = serde_json::from_str(raw).map_err(|err| err.to_string())?;
    Ok(parsed
        .items
        .into_iter()
        .map(|dto| QueueItem {
            task_id: dto.task_id,
            agent_id: dto.agent_id,
            status: dto.status,
            detail: dto.detail,
        })
        .collect())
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

fn is_busy() -> bool {
    QUEUE.lock().map(|inbox| inbox.busy).unwrap_or(true)
}

fn set_busy(busy: bool) {
    if let Ok(mut inbox) = QUEUE.lock() {
        inbox.busy = busy;
    }
}

fn note(item: QueueNote) {
    let waker = match QUEUE.lock() {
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
            return Err("queue response too large".into());
        }
    }

    let header_end = raw
        .windows(4)
        .position(|window| window == b"\r\n\r\n")
        .ok_or("queue response had no headers")?;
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
    fn parse_queue_list_reads_pending_items() {
        let items = parse_queue_list(
            r#"{"items":[{"taskId":"perm_ask","agentId":"agent_1","status":"pending","detail":"bash","teamId":"global"}]}"#,
        )
        .expect("parse");
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].task_id, "perm_ask");
        assert_eq!(items[0].agent_id, "agent_1");
        assert!(items[0].is_pending());
        assert_eq!(items[0].detail, "bash");
    }

    #[test]
    fn listed_pending_item_opens_drawer_after_reload() {
        let mut state = State::default();
        assert!(!state.queue_open);
        note(QueueNote::Listed(vec![QueueItem {
            task_id: "perm_ask".into(),
            agent_id: "agent_1".into(),
            status: "pending".into(),
            detail: "bash".into(),
        }]));
        assert!(poll(&mut state));
        assert!(state.queue_open);
        assert_eq!(state.queue_items.len(), 1);
        assert_eq!(state.queue_items[0].task_id, "perm_ask");
    }
}
