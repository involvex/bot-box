//! Team list/select over the same loopback/LAN worker URL.

use std::io::{Read, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::sync::Mutex;
use std::time::Duration;

use rune::Waker;
use serde::Deserialize;

use crate::stream::{parse_worker_url, WorkerEndpoint};
use crate::State;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TeamEntry {
    pub id: String,
    pub label: String,
}

#[derive(Deserialize)]
struct TeamDto {
    id: String,
    label: String,
}

#[derive(Deserialize)]
struct ListResponse {
    items: Vec<TeamDto>,
}

enum TeamNote {
    List(Vec<TeamEntry>),
    Failed(String),
}

struct TeamInbox {
    notes: Vec<TeamNote>,
    waker: Option<Waker>,
    busy: bool,
}

static TEAMS: Mutex<TeamInbox> = Mutex::new(TeamInbox {
    notes: Vec::new(),
    waker: None,
    busy: false,
});

pub fn install_waker(waker: Waker) {
    if let Ok(mut inbox) = TEAMS.lock() {
        inbox.waker = Some(waker);
    }
}

pub fn poll(state: &mut State) -> bool {
    let notes = match TEAMS.lock() {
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
            TeamNote::List(items) => {
                state.teams = items;
                if !state.teams.iter().any(|row| row.id == state.team_id) {
                    state.team_id = state
                        .teams
                        .first()
                        .map(|row| row.id.clone())
                        .unwrap_or_else(|| "global".into());
                }
                state.team_status = format!("{} teams", state.teams.len());
            }
            TeamNote::Failed(message) => {
                state.team_status = format!("error: {message}");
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
            state.team_status = format!("error url: {message}");
            return;
        }
    };
    set_busy(true);
    state.team_status = "Loading teams…".into();
    std::thread::spawn(move || {
        match http_json(&endpoint, "GET", "/v1/teams") {
            Ok(raw) => match serde_json::from_str::<ListResponse>(&raw) {
                Ok(body) => note(TeamNote::List(
                    body.items
                        .into_iter()
                        .map(|item| TeamEntry {
                            id: item.id,
                            label: item.label,
                        })
                        .collect(),
                )),
                Err(err) => note(TeamNote::Failed(err.to_string())),
            },
            Err(err) => note(TeamNote::Failed(err)),
        }
    });
}

fn is_busy() -> bool {
    TEAMS.lock().map(|inbox| inbox.busy).unwrap_or(true)
}

fn set_busy(busy: bool) {
    if let Ok(mut inbox) = TEAMS.lock() {
        inbox.busy = busy;
    }
}

fn note(item: TeamNote) {
    let waker = match TEAMS.lock() {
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

fn http_json(endpoint: &WorkerEndpoint, method: &str, path: &str) -> Result<String, String> {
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
        if raw.len() > 1_000_000 {
            return Err("teams response too large".into());
        }
    }

    let header_end = raw
        .windows(4)
        .position(|window| window == b"\r\n\r\n")
        .ok_or("teams response had no headers")?;
    let header_text = String::from_utf8_lossy(&raw[..header_end]).to_string();
    let status_line = header_text.lines().next().unwrap_or("");
    let status_ok = status_line.contains(" 200 ") || status_line.ends_with(" 200");
    if !status_ok {
        return Err(format!("worker HTTP {status_line}"));
    }
    String::from_utf8(raw[header_end + 4..].to_vec()).map_err(|err| err.to_string())
}
