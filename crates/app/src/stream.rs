//! Live `/v1/chat/stream` client. The worker URL must be loopback or a private LAN host.

use std::io::{Read, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::sync::Mutex;
use std::time::Duration;

use rune::{Tx, Waker};

use crate::protocol::BotBoxEvent;
use crate::State;

struct Inbox {
    notes: Vec<LiveNote>,
    waker: Option<Waker>,
}

static INBOX: Mutex<Inbox> = Mutex::new(Inbox {
    notes: Vec::new(),
    waker: None,
});

enum LiveNote {
    Event(BotBoxEvent),
    Failed(String),
    End,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct WorkerEndpoint {
    pub host: String,
    pub port: u16,
}

pub fn install_waker(_state: &mut State, waker: Waker) {
    if let Ok(mut inbox) = INBOX.lock() {
        inbox.waker = Some(waker);
    }
}

pub fn poll(state: &mut State, _now: f64, _tx: &mut Tx) -> bool {
    let notes = match INBOX.lock() {
        Ok(mut inbox) => std::mem::take(&mut inbox.notes),
        Err(_) => return false,
    };
    if notes.is_empty() {
        return false;
    }
    for note in notes {
        match note {
            LiveNote::Event(event) => apply_event(state, &event),
            LiveNote::Failed(message) => {
                push_line(state, &format!("error connect: {message}"));
                state.streaming = false;
            }
            LiveNote::End => state.streaming = false,
        }
    }
    true
}

pub fn begin_turn(state: &mut State) {
    if state.streaming {
        return;
    }
    let prompt = state.prompt.text.trim().to_string();
    if prompt.is_empty() {
        push_line(state, "error prompt: type a message before sending");
        return;
    }
    let endpoint = match parse_worker_url(&state.worker_url) {
        Ok(endpoint) => endpoint,
        Err(message) => {
            push_line(state, &format!("error url: {message}"));
            return;
        }
    };
    state.streaming = true;
    push_line(
        state,
        &format!("→ {} · streaming", State::provider_label(state.provider)),
    );
    let body = chat_request_json(state, &prompt);
    std::thread::spawn(move || run_sse(endpoint, body));
}

pub fn chat_request_json(state: &State, prompt: &str) -> String {
    let agent_id = state
        .agents
        .get(state.agent_index)
        .map(|agent| agent.id.as_str())
        .unwrap_or("agent_1");
    serde_json::json!({
        "sessionId": format!("ses_{agent_id}"),
        "agentId": agent_id,
        "providerProfileId": provider_profile_id(state.provider),
        "teamId": state.team_id,
        "messages": [{ "role": "user", "content": prompt }],
    })
    .to_string()
}

pub fn provider_profile_id(index: usize) -> &'static str {
    match index {
        1 => "profile_kilo",
        2 => "profile_gemini",
        3 => "profile_xai",
        4 => "profile_opencode-local",
        5 => "profile_acp-local",
        _ => "profile_openai",
    }
}

pub fn parse_worker_url(input: &str) -> Result<WorkerEndpoint, &'static str> {
    let rest = input
        .trim()
        .strip_prefix("http://")
        .ok_or("worker url must be http://")?;
    if rest.contains('@') || rest.contains(' ') {
        return Err("invalid worker url");
    }
    let (authority, _) = rest.split_once('/').unwrap_or((rest, ""));
    if authority.is_empty() {
        return Err("invalid worker url");
    }
    let (host, port) = if let Some(host) = authority.strip_prefix('[') {
        let (host, port) = host.split_once("]:").ok_or("invalid worker url")?;
        (host, port)
    } else if let Some((host, port)) = authority.rsplit_once(':') {
        (host, port)
    } else {
        (authority, "80")
    };
    if !allowed_host(host) {
        return Err("worker url must target loopback or a private LAN host");
    }
    let port: u16 = port.parse().map_err(|_| "invalid worker url")?;
    Ok(WorkerEndpoint {
        host: host.to_string(),
        port,
    })
}

fn allowed_host(host: &str) -> bool {
    if host.eq_ignore_ascii_case("localhost") {
        return true;
    }
    let Ok(ip) = host.parse::<std::net::Ipv4Addr>() else {
        return false;
    };
    ip.is_loopback() || ip.is_private()
}

pub fn apply_event(state: &mut State, event: &BotBoxEvent) {
    match event {
        BotBoxEvent::Delta { text, .. } => state.stream.push_str(text),
        BotBoxEvent::ToolCall { name, .. } => push_line(state, &format!("[{name}]")),
        BotBoxEvent::Error { code, message, .. } => {
            push_line(state, &format!("error {code}: {message}"));
            state.streaming = false;
        }
        BotBoxEvent::Done { .. } => {
            if !state.stream.ends_with('\n') {
                state.stream.push('\n');
            }
            state.streaming = false;
        }
        BotBoxEvent::RunnerStatus { status, .. } => state.runner_status = status.clone(),
        BotBoxEvent::QueueStatus {
            task_id,
            status,
            detail,
            ..
        } => {
            let extra = detail.as_deref().unwrap_or("").to_string();
            if let Some(item) = state
                .queue_items
                .iter_mut()
                .find(|item| item.task_id == *task_id)
            {
                item.status = status.clone();
                item.detail = extra;
            } else {
                state.queue_items.push(crate::QueueItem {
                    task_id: task_id.clone(),
                    status: status.clone(),
                    detail: extra,
                });
            }
            if !state.queue_open {
                state.queue_open = true;
            }
        }
        BotBoxEvent::Workspace { label, path, .. } => {
            push_line(state, &format!("workspace {label} {path}"));
        }
        BotBoxEvent::FileMeta { name, size, .. } => {
            push_line(state, &format!("file {name} ({size} bytes)"));
        }
        BotBoxEvent::FileChunk { .. }
        | BotBoxEvent::AgentMsg { .. } => {}
    }
}

pub struct SseParser {
    pending: Vec<u8>,
    data: String,
}

impl SseParser {
    pub fn new() -> Self {
        Self {
            pending: Vec::new(),
            data: String::new(),
        }
    }

    pub fn push(&mut self, chunk: &[u8]) -> Vec<String> {
        self.pending.extend_from_slice(chunk);
        let mut out = Vec::new();
        loop {
            let Some(nl) = self.pending.iter().position(|byte| *byte == b'\n') else {
                break;
            };
            let mut line: Vec<u8> = self.pending.drain(..=nl).collect();
            if line.last() == Some(&b'\n') {
                line.pop();
            }
            if line.last() == Some(&b'\r') {
                line.pop();
            }
            if line.is_empty() {
                if !self.data.is_empty() {
                    out.push(std::mem::take(&mut self.data));
                }
                continue;
            }
            let Ok(text) = std::str::from_utf8(&line) else {
                continue;
            };
            if let Some(rest) = text.strip_prefix("data:") {
                if !self.data.is_empty() {
                    self.data.push('\n');
                }
                self.data.push_str(rest.trim_start());
            }
        }
        out
    }
}

impl Default for SseParser {
    fn default() -> Self {
        Self::new()
    }
}

/// Pull complete chunks out of `buf`. `done` is true after the terminating chunk.
pub fn drain_chunked(buf: &mut Vec<u8>) -> Result<(Vec<u8>, bool), String> {
    let mut produced = Vec::new();
    loop {
        let Some(line_end) = find_crlf(buf) else {
            return Ok((produced, false));
        };
        let header = std::str::from_utf8(&buf[..line_end]).map_err(|_| "bad chunk size")?;
        let size_hex = header.split(';').next().unwrap_or("").trim();
        let size = usize::from_str_radix(size_hex, 16).map_err(|_| "bad chunk size")?;
        let header_len = line_end + 2;
        if size == 0 {
            if buf.len() < header_len + 2 {
                return Ok((produced, false));
            }
            buf.drain(..header_len + 2);
            return Ok((produced, true));
        }
        let total = header_len + size + 2;
        if buf.len() < total {
            return Ok((produced, false));
        }
        produced.extend_from_slice(&buf[header_len..header_len + size]);
        buf.drain(..total);
    }
}

fn find_crlf(buf: &[u8]) -> Option<usize> {
    buf.windows(2).position(|pair| pair == b"\r\n")
}

fn push_line(state: &mut State, line: &str) {
    if !state.stream.is_empty() && !state.stream.ends_with('\n') {
        state.stream.push('\n');
    }
    state.stream.push_str(line);
    state.stream.push('\n');
}

fn note(item: LiveNote) {
    let waker = match INBOX.lock() {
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

fn run_sse(endpoint: WorkerEndpoint, body: String) {
    if let Err(message) = post_sse(&endpoint, body.as_bytes()) {
        note(LiveNote::Failed(message));
    }
    note(LiveNote::End);
}

fn post_sse(endpoint: &WorkerEndpoint, body: &[u8]) -> Result<(), String> {
    let addr = format!("{}:{}", endpoint.host, endpoint.port);
    let mut targets = addr.to_socket_addrs().map_err(|err| err.to_string())?;
    let target = targets.next().ok_or("worker address did not resolve")?;
    let mut stream = TcpStream::connect_timeout(&target, Duration::from_secs(3))
        .map_err(|err| err.to_string())?;
    stream
        .set_read_timeout(Some(Duration::from_secs(45)))
        .map_err(|err| err.to_string())?;
    stream
        .set_write_timeout(Some(Duration::from_secs(5)))
        .map_err(|err| err.to_string())?;

    let host_header = format!("{}:{}", endpoint.host, endpoint.port);
    let header = format!(
        "POST /v1/chat/stream HTTP/1.1\r\nHost: {host_header}\r\nContent-Type: application/json\r\nAccept: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    );
    stream.write_all(header.as_bytes()).map_err(|err| err.to_string())?;
    stream.write_all(body).map_err(|err| err.to_string())?;

    let mut raw = Vec::new();
    read_until_headers(&mut stream, &mut raw)?;
    let header_end = find_header_end(&raw).ok_or("worker response had no headers")?;
    let header_text = String::from_utf8_lossy(&raw[..header_end]).to_string();
    let status = header_text.lines().next().unwrap_or("");
    if !status.contains(" 200 ") && !status.ends_with(" 200") {
        return Err(format!("worker HTTP {status}"));
    }
    let chunked = header_text.to_ascii_lowercase().contains("transfer-encoding: chunked");
    raw.drain(..header_end + 4);
    let mut parser = SseParser::new();
    let mut emit = |bytes: &[u8]| {
        for payload in parser.push(bytes) {
            if let Ok(event) = serde_json::from_str::<BotBoxEvent>(&payload) {
                note(LiveNote::Event(event));
            }
        }
    };
    if chunked {
        loop {
            let (bytes, done) = drain_chunked(&mut raw)?;
            emit(&bytes);
            if done {
                break;
            }
            if !read_some(&mut stream, &mut raw)? {
                break;
            }
        }
    } else {
        emit(&raw);
        raw.clear();
        let mut buf = [0u8; 4096];
        loop {
            match stream.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => emit(&buf[..n]),
                Err(err) if err.kind() == std::io::ErrorKind::WouldBlock || err.kind() == std::io::ErrorKind::TimedOut => {
                    break;
                }
                Err(err) => return Err(err.to_string()),
            }
        }
    }
    Ok(())
}

fn read_until_headers(stream: &mut TcpStream, raw: &mut Vec<u8>) -> Result<(), String> {
    loop {
        if find_header_end(raw).is_some() {
            return Ok(());
        }
        if raw.len() > 65_536 {
            return Err("worker headers too large".into());
        }
        if !read_some(stream, raw)? {
            return Err("connection closed before headers".into());
        }
    }
}

fn read_some(stream: &mut TcpStream, raw: &mut Vec<u8>) -> Result<bool, String> {
    let mut buf = [0u8; 4096];
    match stream.read(&mut buf) {
        Ok(0) => Ok(false),
        Ok(n) => {
            raw.extend_from_slice(&buf[..n]);
            Ok(true)
        }
        Err(err) if err.kind() == std::io::ErrorKind::WouldBlock || err.kind() == std::io::ErrorKind::TimedOut => {
            Ok(false)
        }
        Err(err) => Err(err.to_string()),
    }
}

fn find_header_end(buf: &[u8]) -> Option<usize> {
    buf.windows(4).position(|window| window == b"\r\n\r\n")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde::Deserialize;

    #[derive(Deserialize)]
    struct StreamRequestProbe {
        #[serde(rename = "providerProfileId")]
        provider_profile_id: String,
        #[serde(rename = "teamId")]
        team_id: String,
        #[serde(rename = "agentId")]
        agent_id: String,
    }

    #[test]
    fn worker_url_allows_loopback_and_rejects_public_hosts() {
        assert_eq!(
            parse_worker_url("http://127.0.0.1:8787").unwrap(),
            WorkerEndpoint {
                host: "127.0.0.1".into(),
                port: 8787
            }
        );
        assert!(parse_worker_url("http://192.168.1.20:8787/").is_ok());
        assert!(parse_worker_url("http://169.254.169.254/").is_err());
        assert!(parse_worker_url("https://127.0.0.1:8787").is_err());
        assert!(parse_worker_url("http://example.com").is_err());
    }

    #[test]
    fn sse_parser_yields_one_payload_per_event() {
        let mut parser = SseParser::new();
        let raw = "data: {\"type\":\"delta\"}\n\ndata: {\"type\":\"done\"}\n\n";
        assert_eq!(
            parser.push(raw.as_bytes()),
            vec!["{\"type\":\"delta\"}".to_string(), "{\"type\":\"done\"}".to_string()]
        );
    }

    #[test]
    fn chunked_body_reassembles_across_partial_reads() {
        let mut buf = b"5\r\nhello\r\n".to_vec();
        let (bytes, done) = drain_chunked(&mut buf).unwrap();
        assert_eq!(bytes, b"hello");
        assert!(!done);
        buf.extend_from_slice(b"0\r\n\r\n");
        let (bytes, done) = drain_chunked(&mut buf).unwrap();
        assert!(bytes.is_empty());
        assert!(done);
    }

    #[test]
    fn delta_appends_and_done_stops() {
        let mut state = State::default();
        state.streaming = true;
        apply_event(
            &mut state,
            &serde_json::from_str(r#"{"type":"delta","sessionId":"s","agentId":"agent_1","text":"Hi"}"#)
                .unwrap(),
        );
        apply_event(
            &mut state,
            &serde_json::from_str(
                r#"{"type":"done","sessionId":"s","agentId":"agent_1","finishReason":"stop"}"#,
            )
            .unwrap(),
        );
        assert_eq!(state.stream, "Hi\n");
        assert!(!state.streaming);
    }

    #[test]
    fn request_names_the_selected_provider_profile() {
        let mut state = State::default();
        state.provider = 4;
        state.agent_index = 1;
        let raw = chat_request_json(&state, "hello");
        let probe: StreamRequestProbe = serde_json::from_str(&raw).unwrap();
        assert_eq!(probe.provider_profile_id, "profile_opencode-local");
        assert_eq!(probe.agent_id, "agent_2");
        assert_eq!(probe.team_id, "global");

        state.provider = 5;
        let acp = chat_request_json(&state, "hello");
        let acp_probe: StreamRequestProbe = serde_json::from_str(&acp).unwrap();
        assert_eq!(acp_probe.provider_profile_id, "profile_acp-local");
    }

    #[test]
    fn empty_prompt_refuses_to_start_a_turn() {
        let mut state = State::default();
        begin_turn(&mut state);
        assert!(!state.streaming);
        assert!(state.prompt.text.is_empty());
        assert!(state.stream.contains("error prompt"));
    }
}
