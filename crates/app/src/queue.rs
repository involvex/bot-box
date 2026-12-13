//! Approve / reject queue tasks (including OpenCode ask permissions) via the worker.

use std::io::{Read, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::sync::Mutex;
use std::time::Duration;

use rune::Waker;

use crate::stream::{parse_worker_url, WorkerEndpoint};
use crate::State;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct QueueItem {
    pub task_id: String,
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

enum QueueNote {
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
            QueueNote::Settled { task_id, status } => {
                if let Some(item) = state
                    .queue_items
                    .iter_mut()
                    .find(|item| item.task_id == task_id)
                {
                    item.status = status.clone();
                }
                state.stream.push_str(&format!("\nqueue {task_id} → {status}\n"));
            }
            QueueNote::Failed(message) => {
                state.stream.push_str(&format!("\nerror queue: {message}\n"));
            }
        }
    }
    true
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
            state.stream.push_str(&format!("\nerror queue: {message}\n"));
            return;
        }
    };
    set_busy(true);
    let path = format!(
        "/v1/queues/{}/{action}",
        encode_path_segment(&task_id)
    );
    let expected = if action == "approve" {
        "approved"
    } else {
        "rejected"
    }
    .to_string();
    let body = format!(r#"{{"teamId":"{}"}}"#, state.team_id);
    std::thread::spawn(move || {
        match http_json(&endpoint, "POST", &path, Some(body.as_bytes())) {
            Ok(_) => note(QueueNote::Settled {
                task_id,
                status: expected,
            }),
            Err(err) => note(QueueNote::Failed(err)),
        }
    });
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
