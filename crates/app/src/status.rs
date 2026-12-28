//! Worker health and runner status for the shell badge.

use std::io::{Read, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::sync::Mutex;
use std::time::Duration;

use rune::Waker;
use serde::Deserialize;

use crate::stream::{friendly_worker_error, parse_worker_url, WorkerEndpoint};
use crate::State;

enum StatusNote {
    Health { online: bool, message: String },
    Runner(String),
}

struct StatusInbox {
    notes: Vec<StatusNote>,
    waker: Option<Waker>,
    busy: bool,
}

static STATUS: Mutex<StatusInbox> = Mutex::new(StatusInbox {
    notes: Vec::new(),
    waker: None,
    busy: false,
});

#[derive(Deserialize)]
struct HealthDto {
    ok: Option<bool>,
}

#[derive(Deserialize)]
struct TeamDto {
    #[serde(rename = "runnerStatus")]
    runner_status: Option<String>,
}

pub fn install_waker(waker: Waker) {
    if let Ok(mut inbox) = STATUS.lock() {
        inbox.waker = Some(waker);
    }
}

pub fn poll(state: &mut State) -> bool {
    let notes = match STATUS.lock() {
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
            StatusNote::Health { online, message } => {
                state.worker_online = online;
                if !online {
                    state.status_line = message;
                } else if state.status_line.starts_with("Worker unreachable") {
                    state.status_line.clear();
                }
            }
            StatusNote::Runner(status) => {
                state.runner_status = status;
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
            state.worker_online = false;
            state.status_line = format!("error url: {message}");
            return;
        }
    };
    let worker_url = state.worker_url.clone();
    let team_id = state.team_id.clone();
    set_busy(true);
    std::thread::spawn(move || {
        match http_json(&endpoint, "GET", "/v1/health") {
            Ok(raw) => {
                let online = serde_json::from_str::<HealthDto>(&raw)
                    .ok()
                    .and_then(|body| body.ok)
                    .unwrap_or(false);
                note(StatusNote::Health {
                    online,
                    message: if online {
                        String::new()
                    } else {
                        format!("Worker unhealthy at {worker_url}")
                    },
                });
            }
            Err(err) => note(StatusNote::Health {
                online: false,
                message: friendly_worker_error(&worker_url, &err),
            }),
        }
        let path = format!("/v1/teams/{}", url_encode(&team_id));
        if let Ok(raw) = http_json(&endpoint, "GET", &path) {
            if let Ok(team) = serde_json::from_str::<TeamDto>(&raw) {
                if let Some(status) = team.runner_status {
                    note(StatusNote::Runner(status));
                }
            }
        }
    });
}

fn is_busy() -> bool {
    STATUS.lock().map(|inbox| inbox.busy).unwrap_or(true)
}

fn set_busy(busy: bool) {
    if let Ok(mut inbox) = STATUS.lock() {
        inbox.busy = busy;
    }
}

fn note(item: StatusNote) {
    let waker = match STATUS.lock() {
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

fn http_json(endpoint: &WorkerEndpoint, method: &str, path: &str) -> Result<String, String> {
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
    let header = format!(
        "{method} {path} HTTP/1.1\r\nHost: {host_header}\r\nAccept: application/json\r\nConnection: close\r\n\r\n",
    );
    stream
        .write_all(header.as_bytes())
        .map_err(|err| err.to_string())?;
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
            return Err("status response too large".into());
        }
    }
    let header_end = raw
        .windows(4)
        .position(|window| window == b"\r\n\r\n")
        .ok_or("status response had no headers")?;
    let header_text = String::from_utf8_lossy(&raw[..header_end]).to_string();
    let status_line = header_text.lines().next().unwrap_or("");
    if !(status_line.contains(" 200 ") || status_line.ends_with(" 200")) {
        return Err(format!("worker HTTP {status_line}"));
    }
    String::from_utf8(raw[header_end + 4..].to_vec()).map_err(|err| err.to_string())
}
