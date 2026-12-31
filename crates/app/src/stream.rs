//! Live `/v1/chat/stream` client. The worker URL must be loopback or a private LAN host.

use std::io::{Read, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use rune::{Tx, Waker};

use crate::protocol::BotBoxEvent;
use crate::{ChatTurn, State};

pub const CHAT_HISTORY_LIMIT: usize = 40;

static SESSION_SEQ: AtomicU64 = AtomicU64::new(1);

struct Inbox {
    notes: Vec<LiveNote>,
    waker: Option<Waker>,
    resume_busy: bool,
    resume_session_id: String,
}

static INBOX: Mutex<Inbox> = Mutex::new(Inbox {
    notes: Vec::new(),
    waker: None,
    resume_busy: false,
    resume_session_id: String::new(),
});

enum LiveNote {
    Event(BotBoxEvent),
    Failed(String),
    End,
    Resumed {
        session_id: String,
        turns: Vec<ChatTurn>,
    },
    ResumeFailed(String),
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
        Ok(mut inbox) => {
            let notes = std::mem::take(&mut inbox.notes);
            for note in &notes {
                match note {
                    LiveNote::Resumed { session_id, .. }
                        if session_id == &inbox.resume_session_id =>
                    {
                        inbox.resume_busy = false;
                    }
                    LiveNote::ResumeFailed(_) => inbox.resume_busy = false,
                    _ => {}
                }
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
            LiveNote::Event(event) => apply_event(state, &event),
            LiveNote::Failed(message) => {
                state.status_line = friendly_worker_error(&state.worker_url, &message);
                state.streaming = false;
            }
            LiveNote::End => state.streaming = false,
            LiveNote::Resumed { session_id, turns } => {
                if session_id == state.session_id {
                    apply_resumed_turns(state, turns);
                }
            }
            LiveNote::ResumeFailed(message) => {
                state.status_line = friendly_worker_error(&state.worker_url, &message);
            }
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
        state.status_line = "Type a message before sending".into();
        return;
    }
    let endpoint = match parse_worker_url(&state.worker_url) {
        Ok(endpoint) => endpoint,
        Err(message) => {
            state.status_line = format!("error url: {message}");
            return;
        }
    };
    let custom_save = if state.provider == 6 {
        match custom_profile_body(state) {
            Ok(body) => Some(body),
            Err(message) => {
                state.status_line = format!("error custom: {message}");
                return;
            }
        }
    } else {
        None
    };
    state.status_line.clear();
    sync_session_id(state);
    state.streaming = true;
    state.turn_assistant.clear();
    state.avatar_tool = None;
    state.avatar_error_agent = None;
    state.chat_history.push(ChatTurn {
        role: "user".into(),
        content: prompt.clone(),
    });
    trim_chat_history(state);
    let model = resolved_model(state);
    let header = if model.is_empty() {
        format!("→ {} · streaming", State::provider_label(state.provider))
    } else {
        format!(
            "→ {} · {model} · streaming",
            State::provider_label(state.provider)
        )
    };
    push_line(state, &header);
    let body = chat_request_json(state, &prompt);
    std::thread::spawn(move || run_sse(endpoint, body, custom_save));
}

const CLOUD_PROVIDER_SECRET_NAMES: &[&str] = &[
    "OPENAI_API_KEY",
    "KILO_API_KEY",
    "GEMINI_API_KEY",
    "XAI_API_KEY",
    "CUSTOM_API_KEY",
];

fn is_cloud_provider_secret_name(value: &str) -> bool {
    CLOUD_PROVIDER_SECRET_NAMES.contains(&value)
}

fn is_allowed_cloud_base_url(value: &str) -> bool {
    let trimmed = value.trim();
    let (https, rest) = if let Some(rest) = trimmed.strip_prefix("https://") {
        (true, rest)
    } else if let Some(rest) = trimmed.strip_prefix("http://") {
        (false, rest)
    } else {
        return false;
    };
    if rest.contains('@') || rest.contains(' ') {
        return false;
    }
    let authority = rest.split('/').next().unwrap_or("");
    if authority.is_empty() {
        return false;
    }
    if https {
        return true;
    }
    let host = if let Some(host) = authority.strip_prefix('[') {
        host.split_once(']').map(|(h, _)| h).unwrap_or("")
    } else if let Some((host, _port)) = authority.rsplit_once(':') {
        host
    } else {
        authority
    };
    allowed_lan_host(host)
}

fn allowed_lan_host(host: &str) -> bool {
    if host.eq_ignore_ascii_case("localhost") || host == "::1" {
        return true;
    }
    let Ok(ip) = host.parse::<std::net::Ipv4Addr>() else {
        return false;
    };
    ip.is_loopback() || ip.is_private()
}

fn custom_profile_body(state: &State) -> Result<String, String> {
    let base_url = state.custom_base_url.text.trim();
    let model = state.custom_model.text.trim();
    let secret_name = state.custom_secret_name.text.trim();
    if base_url.is_empty() || model.is_empty() || secret_name.is_empty() {
        return Err("set base URL, model, and secret name".into());
    }
    if !is_cloud_provider_secret_name(secret_name) {
        return Err("secret name must be a known provider key".into());
    }
    if !is_allowed_cloud_base_url(base_url) {
        return Err("cloud base URL must be https or a loopback/LAN http host".into());
    }
    Ok(serde_json::json!({
        "presetId": "custom",
        "baseUrl": base_url,
        "model": model,
        "secretName": secret_name,
    })
    .to_string())
}

pub fn chat_request_json(state: &State, prompt: &str) -> String {
    let agent_id = state
        .agents
        .get(state.agent_index)
        .map(|agent| agent.id.as_str())
        .unwrap_or("agent_1");
    let session_id = if state.session_id.is_empty() {
        format!("ses_{agent_id}")
    } else {
        state.session_id.clone()
    };
    let mut messages: Vec<serde_json::Value> = state
        .chat_history
        .iter()
        .rev()
        .take(CHAT_HISTORY_LIMIT)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .map(|turn| {
            serde_json::json!({
                "role": turn.role,
                "content": turn.content,
            })
        })
        .collect();
    // Unit tests may call this without begin_turn having pushed the user turn yet.
    let already_has_prompt = messages
        .last()
        .map(|msg| {
            msg.get("role").and_then(|value| value.as_str()) == Some("user")
                && msg.get("content").and_then(|value| value.as_str()) == Some(prompt)
        })
        .unwrap_or(false);
    if !already_has_prompt {
        messages.push(serde_json::json!({ "role": "user", "content": prompt }));
        if messages.len() > CHAT_HISTORY_LIMIT {
            let skip = messages.len() - CHAT_HISTORY_LIMIT;
            messages = messages.into_iter().skip(skip).collect();
        }
    }
    let mut body = serde_json::json!({
        "sessionId": session_id,
        "agentId": agent_id,
        "providerProfileId": provider_profile_id(state.provider),
        "teamId": state.team_id,
        "messages": messages,
    });
    let model = resolved_model(state);
    if !model.is_empty() {
        body["model"] = serde_json::Value::String(model);
    }
    body.to_string()
}

/// Profile default, or the per-turn override when the Model field is set.
pub fn resolved_model(state: &State) -> String {
    let override_model = state.turn_model.text.trim();
    if !override_model.is_empty() {
        return override_model.to_string();
    }
    if state.provider == 6 {
        let custom = state.custom_model.text.trim();
        if !custom.is_empty() {
            return custom.to_string();
        }
    }
    State::provider_default_model(state.provider).to_string()
}

pub fn select_agent(state: &mut State, index: usize) {
    if index >= state.agents.len() {
        return;
    }
    let keep_settings = state.screen == 4;
    state.agent_index = index;
    crate::messages::seed_form(state);
    if keep_settings {
        crate::agents::sync_form(state);
        return;
    }
    state.screen = 0;
    // Agent switch resumes that agent's default session (`ses_{agentId}`).
    state.session_id.clear();
    sync_session_id(state);
    state.chat_history.clear();
    state.turn_assistant.clear();
    state.stream.clear();
    state.streaming = false;
    state.avatar_tool = None;
    state.avatar_error_agent = None;
    resume_session(state);
    crate::sessions::refresh(state);
}

/// Start a blank chat: mint a fresh `sessionId` and clear the in-memory stream.
/// Stored turns for the previous session stay in D1 and remain resumable.
pub fn new_chat(state: &mut State) {
    let agent_id = state
        .agents
        .get(state.agent_index)
        .map(|agent| agent.id.as_str())
        .unwrap_or("agent_1");
    state.session_id = mint_session_id(agent_id);
    state.chat_history.clear();
    state.turn_assistant.clear();
    state.stream.clear();
    state.streaming = false;
    state.avatar_tool = None;
    state.avatar_error_agent = None;
    state.screen = 0;
}

/// Reopen a persisted session for the selected agent and reload its turns.
pub fn switch_session(state: &mut State, session_id: String) {
    let agent_id = state
        .agents
        .get(state.agent_index)
        .map(|agent| agent.id.as_str())
        .unwrap_or("agent_1");
    if !session_belongs_to_agent(&session_id, agent_id) {
        state.status_line = "That session belongs to another agent".into();
        return;
    }
    state.session_id = session_id;
    state.chat_history.clear();
    state.turn_assistant.clear();
    state.stream.clear();
    state.streaming = false;
    state.avatar_tool = None;
    state.avatar_error_agent = None;
    state.screen = 0;
    resume_session(state);
}

pub fn resume_session(state: &mut State) {
    sync_session_id(state);
    let session_id = state.session_id.clone();
    if resume_busy_for(&session_id) {
        return;
    }
    let endpoint = match parse_worker_url(&state.worker_url) {
        Ok(endpoint) => endpoint,
        Err(_) => return,
    };
    set_resume_busy(true, &session_id);
    std::thread::spawn(move || {
        let path = format!(
            "/v1/sessions/{}/turns?limit={}",
            url_encode(&session_id),
            CHAT_HISTORY_LIMIT
        );
        match http_get_json(&endpoint, &path) {
            Ok(raw) => match parse_turns_response(&raw) {
                Ok(turns) => note(LiveNote::Resumed { session_id, turns }),
                Err(err) => note(LiveNote::ResumeFailed(err)),
            },
            Err(err) => note(LiveNote::ResumeFailed(err)),
        }
    });
}

pub fn apply_resumed_turns(state: &mut State, turns: Vec<ChatTurn>) {
    state.chat_history = turns;
    trim_chat_history(state);
    state.stream = render_history_stream(&state.chat_history);
    state.turn_assistant.clear();
}

pub fn render_history_stream(turns: &[ChatTurn]) -> String {
    let mut out = String::new();
    for turn in turns {
        if !out.is_empty() && !out.ends_with('\n') {
            out.push('\n');
        }
        match turn.role.as_str() {
            "user" => {
                out.push_str("You: ");
                out.push_str(&turn.content);
                out.push('\n');
            }
            "assistant" => {
                out.push_str(&turn.content);
                if !turn.content.ends_with('\n') {
                    out.push('\n');
                }
            }
            other => {
                out.push('[');
                out.push_str(other);
                out.push_str("] ");
                out.push_str(&turn.content);
                out.push('\n');
            }
        }
    }
    out
}

pub fn parse_turns_response(raw: &str) -> Result<Vec<ChatTurn>, String> {
    #[derive(serde::Deserialize)]
    struct TurnDto {
        role: String,
        content: String,
    }
    #[derive(serde::Deserialize)]
    struct TurnsResponse {
        #[serde(default)]
        turns: Vec<TurnDto>,
    }
    let body: TurnsResponse = serde_json::from_str(raw).map_err(|err| err.to_string())?;
    Ok(body
        .turns
        .into_iter()
        .map(|turn| ChatTurn {
            role: turn.role,
            content: turn.content,
        })
        .collect())
}

fn sync_session_id(state: &mut State) {
    let agent_id = state
        .agents
        .get(state.agent_index)
        .map(|agent| agent.id.as_str())
        .unwrap_or("agent_1");
    if session_belongs_to_agent(&state.session_id, agent_id) {
        return;
    }
    state.session_id = format!("ses_{agent_id}");
}

fn session_belongs_to_agent(session_id: &str, agent_id: &str) -> bool {
    let prefix = format!("ses_{agent_id}");
    session_id == prefix || session_id.starts_with(&format!("{prefix}_"))
}

fn mint_session_id(agent_id: &str) -> String {
    let seq = SESSION_SEQ.fetch_add(1, Ordering::Relaxed);
    let ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    format!("ses_{agent_id}_{ms}_{seq}")
}

fn trim_chat_history(state: &mut State) {
    if state.chat_history.len() > CHAT_HISTORY_LIMIT {
        let skip = state.chat_history.len() - CHAT_HISTORY_LIMIT;
        state.chat_history.drain(..skip);
    }
}

fn resume_busy_for(session_id: &str) -> bool {
    INBOX
        .lock()
        .map(|inbox| inbox.resume_busy && inbox.resume_session_id == session_id)
        .unwrap_or(true)
}

fn set_resume_busy(busy: bool, session_id: &str) {
    if let Ok(mut inbox) = INBOX.lock() {
        inbox.resume_busy = busy;
        inbox.resume_session_id = if busy {
            session_id.to_string()
        } else {
            String::new()
        };
    }
}

pub fn provider_profile_id(index: usize) -> &'static str {
    match index {
        1 => "profile_kilo",
        2 => "profile_gemini",
        3 => "profile_xai",
        4 => "profile_opencode-local",
        5 => "profile_acp-local",
        6 => "profile_custom",
        _ => "profile_openai",
    }
}

pub fn friendly_worker_error(worker_url: &str, err: &str) -> String {
    let lower = err.to_ascii_lowercase();
    if lower.contains("refused")
        || lower.contains("10061")
        || lower.contains("os error 111")
        || lower.contains("timed out")
        || lower.contains("timeout")
        || lower.contains("failed to connect")
        || lower.contains("actively refused")
    {
        format!("Worker unreachable at {worker_url}. Start bun run --filter @botbox/worker dev")
    } else {
        err.to_string()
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
        BotBoxEvent::Delta { text, .. } => {
            state.turn_assistant.push_str(text);
            state.stream.push_str(text);
        }
        BotBoxEvent::ToolCall { name, .. } => {
            state.avatar_tool = Some(name.clone());
            push_line(state, &format!("[{name}]"));
        }
        BotBoxEvent::Error {
            code,
            message,
            agent_id,
            ..
        } => {
            state.turn_assistant.clear();
            state.avatar_tool = None;
            state.avatar_error_agent = agent_id.clone().or_else(|| {
                state
                    .agents
                    .get(state.agent_index)
                    .map(|agent| agent.id.clone())
            });
            state.status_line = format!("{code}: {message}");
            state.streaming = false;
        }
        BotBoxEvent::Done { agent_id, .. } => {
            if !state.turn_assistant.is_empty() {
                state.chat_history.push(ChatTurn {
                    role: "assistant".into(),
                    content: std::mem::take(&mut state.turn_assistant),
                });
                trim_chat_history(state);
            }
            if !state.stream.ends_with('\n') {
                state.stream.push('\n');
            }
            state.avatar_tool = None;
            state.streaming = false;
            crate::avatar::stamp_gesture(state, crate::avatar::Gesture::Hop, agent_id, 0.45);
        }
        BotBoxEvent::RunnerStatus { status, .. } => state.runner_status = status.clone(),
        BotBoxEvent::QueueStatus {
            task_id,
            agent_id,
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
                if item.agent_id.is_empty() {
                    item.agent_id = agent_id.clone();
                }
            } else {
                state.queue_items.push(crate::QueueItem {
                    task_id: task_id.clone(),
                    agent_id: agent_id.clone(),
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
        BotBoxEvent::AgentMsg {
            from_agent_id,
            to_agent_id,
            message_id,
            body,
            created_at,
        } => {
            if state
                .messages_items
                .iter()
                .any(|item| item.message_id == *message_id)
            {
                return;
            }
            push_line(
                state,
                &format!("[msg {from_agent_id} → {to_agent_id}] {body}"),
            );
            state.messages_items.insert(
                0,
                crate::messages::MessageEntry {
                    message_id: message_id.clone(),
                    from_agent_id: from_agent_id.clone(),
                    to_agent_id: to_agent_id.clone(),
                    body: body.clone(),
                    created_at: created_at.clone(),
                },
            );
            crate::avatar::stamp_gesture(state, crate::avatar::Gesture::Glance, to_agent_id, 0.7);
        }
        BotBoxEvent::FileChunk { .. } => {}
    }
}

pub struct SseParser {
    pending: Vec<u8>,
    data: String,
    event_id: Option<u64>,
    last_id: u64,
}

impl SseParser {
    pub fn new() -> Self {
        Self {
            pending: Vec::new(),
            data: String::new(),
            event_id: None,
            last_id: 0,
        }
    }

    pub fn last_id(&self) -> u64 {
        self.last_id
    }

    pub fn push_with_ids(&mut self, chunk: &[u8]) -> Vec<(u64, String)> {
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
                    let id = self.event_id.take().unwrap_or(self.last_id);
                    if id > 0 {
                        self.last_id = id;
                    }
                    out.push((id, std::mem::take(&mut self.data)));
                } else {
                    self.event_id = None;
                }
                continue;
            }
            let Ok(text) = std::str::from_utf8(&line) else {
                continue;
            };
            if let Some(rest) = text.strip_prefix("id:") {
                self.event_id = rest.trim().parse().ok();
                continue;
            }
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

fn http_get_json(endpoint: &WorkerEndpoint, path: &str) -> Result<String, String> {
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
    let request = format!(
        "GET {path} HTTP/1.1\r\nHost: {host_header}\r\nAccept: application/json\r\nConnection: close\r\n\r\n",
    );
    stream
        .write_all(request.as_bytes())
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
        if raw.len() > 2_000_000 {
            return Err("turns response too large".into());
        }
    }

    let header_end = find_header_end(&raw).ok_or("missing response headers")?;
    let headers = std::str::from_utf8(&raw[..header_end]).map_err(|err| err.to_string())?;
    let status_line = headers.lines().next().unwrap_or("");
    let status_ok = status_line.contains(" 200 ") || status_line.ends_with(" 200");
    if !status_ok {
        return Err(format!("worker HTTP {status_line}"));
    }
    let mut body = raw[header_end + 4..].to_vec();
    if headers
        .to_ascii_lowercase()
        .contains("transfer-encoding: chunked")
    {
        let mut decoded = Vec::new();
        loop {
            let (piece, done) = drain_chunked(&mut body)?;
            decoded.extend_from_slice(&piece);
            if done {
                break;
            }
            if body.is_empty() {
                break;
            }
        }
        return String::from_utf8(decoded).map_err(|err| err.to_string());
    }
    String::from_utf8(body).map_err(|err| err.to_string())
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

const SSE_MAX_ATTEMPTS: u32 = 4;

fn sse_backoff(attempt: u32) -> Duration {
    let shift = attempt.saturating_sub(1).min(4);
    let ms = 200u64.saturating_mul(1 << shift).min(2_000);
    Duration::from_millis(ms)
}

fn sse_fatal(err: &str) -> bool {
    let lower = err.to_ascii_lowercase();
    lower.contains(" 400")
        || lower.contains(" 401")
        || lower.contains(" 403")
        || lower.contains(" 404")
        || lower.contains("unknown_provider")
        || lower.contains("invalid_team_id")
}

fn run_sse(endpoint: WorkerEndpoint, body: String, custom_save: Option<String>) {
    if let Some(profile_body) = custom_save {
        if let Err(message) = post_provider_profile(&endpoint, profile_body.as_bytes()) {
            note(LiveNote::Failed(message));
            note(LiveNote::End);
            return;
        }
    }
    let mut last_id = 0u64;
    let mut started = false;
    let mut terminal = false;
    let mut last_err: Option<String> = None;
    for attempt in 1..=SSE_MAX_ATTEMPTS {
        if attempt > 1 {
            std::thread::sleep(sse_backoff(attempt - 1));
        }
        match post_sse(&endpoint, &body, last_id, started) {
            Ok(outcome) => {
                last_id = outcome.last_id.max(last_id);
                started = started || outcome.started;
                if outcome.saw_terminal {
                    terminal = true;
                    last_err = None;
                    break;
                }
                if outcome.closed_cleanly {
                    last_err = None;
                    break;
                }
                last_err = Some("stream dropped".into());
            }
            Err(message) => {
                last_err = Some(message.clone());
                if sse_fatal(&message) {
                    break;
                }
            }
        }
    }
    if !terminal {
        if let Some(message) = last_err {
            note(LiveNote::Failed(message));
        }
    }
    note(LiveNote::End);
}

struct SseOutcome {
    last_id: u64,
    started: bool,
    saw_terminal: bool,
    closed_cleanly: bool,
}

fn post_provider_profile(endpoint: &WorkerEndpoint, body: &[u8]) -> Result<(), String> {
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
        "POST /v1/providers HTTP/1.1\r\nHost: {host_header}\r\nContent-Type: application/json\r\nAccept: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    );
    stream
        .write_all(header.as_bytes())
        .map_err(|err| err.to_string())?;
    stream.write_all(body).map_err(|err| err.to_string())?;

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
            return Err("provider profile response too large".into());
        }
    }

    let header_end = raw
        .windows(4)
        .position(|window| window == b"\r\n\r\n")
        .ok_or("provider profile response had no headers")?;
    let header_text = String::from_utf8_lossy(&raw[..header_end]).to_string();
    let status_line = header_text.lines().next().unwrap_or("");
    let status_ok = status_line.contains(" 200 ")
        || status_line.ends_with(" 200")
        || status_line.contains(" 201 ")
        || status_line.ends_with(" 201");
    if !status_ok {
        return Err(format!("save profile failed: {status_line}"));
    }
    Ok(())
}

fn resume_body(body: &str, last_id: u64) -> String {
    let Ok(mut value) = serde_json::from_str::<serde_json::Value>(body) else {
        return body.to_string();
    };
    if let Some(obj) = value.as_object_mut() {
        obj.insert("resume".into(), serde_json::Value::Bool(true));
        obj.insert("lastEventId".into(), serde_json::Value::from(last_id));
    }
    value.to_string()
}

fn post_sse(
    endpoint: &WorkerEndpoint,
    body: &str,
    last_id: u64,
    resume: bool,
) -> Result<SseOutcome, String> {
    let payload = if resume {
        resume_body(body, last_id)
    } else {
        body.to_string()
    };
    let bytes = payload.as_bytes();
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
    let last_header = if resume {
        format!("Last-Event-ID: {last_id}\r\n")
    } else {
        String::new()
    };
    let header = format!(
        "POST /v1/chat/stream HTTP/1.1\r\nHost: {host_header}\r\nContent-Type: application/json\r\nAccept: text/event-stream\r\n{last_header}Content-Length: {}\r\nConnection: close\r\n\r\n",
        bytes.len()
    );
    stream
        .write_all(header.as_bytes())
        .map_err(|err| err.to_string())?;
    stream.write_all(bytes).map_err(|err| err.to_string())?;

    let mut raw = Vec::new();
    read_until_headers(&mut stream, &mut raw)?;
    let header_end = find_header_end(&raw).ok_or("worker response had no headers")?;
    let header_text = String::from_utf8_lossy(&raw[..header_end]).to_string();
    let status = header_text.lines().next().unwrap_or("");
    if !status.contains(" 200 ") && !status.ends_with(" 200") {
        return Err(format!("worker HTTP {status}"));
    }
    let chunked = header_text
        .to_ascii_lowercase()
        .contains("transfer-encoding: chunked");
    raw.drain(..header_end + 4);
    let mut parser = SseParser::new();
    if last_id > 0 {
        parser.last_id = last_id;
    }
    let mut saw_terminal = false;
    let mut emit = |chunk: &[u8]| {
        for (_, payload) in parser.push_with_ids(chunk) {
            if let Ok(event) = serde_json::from_str::<BotBoxEvent>(&payload) {
                if matches!(event, BotBoxEvent::Done { .. } | BotBoxEvent::Error { .. }) {
                    saw_terminal = true;
                }
                note(LiveNote::Event(event));
            }
        }
    };
    let mut closed_cleanly = false;
    if chunked {
        loop {
            let (piece, done) = drain_chunked(&mut raw)?;
            emit(&piece);
            if done {
                closed_cleanly = true;
                break;
            }
            match read_some(&mut stream, &mut raw) {
                Ok(true) => {}
                Ok(false) => break,
                Err(err) => return Err(err),
            }
        }
    } else {
        emit(&raw);
        raw.clear();
        let mut buf = [0u8; 4096];
        loop {
            match stream.read(&mut buf) {
                Ok(0) => {
                    closed_cleanly = true;
                    break;
                }
                Ok(n) => emit(&buf[..n]),
                Err(err)
                    if err.kind() == std::io::ErrorKind::WouldBlock
                        || err.kind() == std::io::ErrorKind::TimedOut =>
                {
                    break;
                }
                Err(err) => return Err(err.to_string()),
            }
        }
    }
    Ok(SseOutcome {
        last_id: parser.last_id(),
        started: true,
        saw_terminal,
        closed_cleanly,
    })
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
        Err(err)
            if err.kind() == std::io::ErrorKind::WouldBlock
                || err.kind() == std::io::ErrorKind::TimedOut =>
        {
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
        model: Option<String>,
    }

    #[test]
    fn custom_profile_body_guards_secret_and_url() {
        let mut state = State::default();
        state.custom_model = rune::TextEdit::new("demo-model");
        state.custom_secret_name = rune::TextEdit::new("CUSTOM_API_KEY");
        state.custom_base_url = rune::TextEdit::new("https://llm.example.com/v1");
        assert!(custom_profile_body(&state).is_ok());

        state.custom_base_url = rune::TextEdit::new("http://127.0.0.1:4096/v1");
        assert!(custom_profile_body(&state).is_ok());

        state.custom_base_url = rune::TextEdit::new("http://evil.example/v1");
        assert!(custom_profile_body(&state).is_err());

        state.custom_base_url = rune::TextEdit::new("https://llm.example.com/v1");
        state.custom_secret_name = rune::TextEdit::new("RUNNER_TOKEN");
        assert!(custom_profile_body(&state).is_err());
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
            parser
                .push_with_ids(raw.as_bytes())
                .into_iter()
                .map(|(_, payload)| payload)
                .collect::<Vec<_>>(),
            vec![
                "{\"type\":\"delta\"}".to_string(),
                "{\"type\":\"done\"}".to_string()
            ]
        );
    }

    #[test]
    fn sse_parser_tracks_event_ids() {
        let mut parser = SseParser::new();
        let raw = "id: 4\ndata: {\"type\":\"delta\"}\n\nid: 5\ndata: {\"type\":\"done\"}\n\n";
        let events = parser.push_with_ids(raw.as_bytes());
        assert_eq!(events[0].0, 4);
        assert_eq!(events[1].0, 5);
        assert_eq!(parser.last_id(), 5);
    }

    #[test]
    fn sse_backoff_grows_then_caps() {
        assert_eq!(sse_backoff(1), Duration::from_millis(200));
        assert_eq!(sse_backoff(2), Duration::from_millis(400));
        assert_eq!(sse_backoff(8), Duration::from_millis(2_000));
    }

    #[test]
    fn resume_body_marks_retry_without_dropping_session() {
        let raw = resume_body(
            r#"{"sessionId":"ses_agent_1","agentId":"agent_1","messages":[]}"#,
            9,
        );
        assert!(raw.contains("\"resume\":true"));
        assert!(raw.contains("\"lastEventId\":9"));
        assert!(raw.contains("ses_agent_1"));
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
            &serde_json::from_str(
                r#"{"type":"delta","sessionId":"s","agentId":"agent_1","text":"Hi"}"#,
            )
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
        sync_session_id(&mut state);
        let raw = chat_request_json(&state, "hello");
        let probe: StreamRequestProbe = serde_json::from_str(&raw).unwrap();
        assert_eq!(probe.provider_profile_id, "profile_opencode-local");
        assert_eq!(probe.agent_id, "agent_2");
        assert_eq!(probe.team_id, "global");

        state.provider = 5;
        let acp = chat_request_json(&state, "hello");
        let acp_probe: StreamRequestProbe = serde_json::from_str(&acp).unwrap();
        assert_eq!(acp_probe.provider_profile_id, "profile_acp-local");

        state.provider = 6;
        let custom = chat_request_json(&state, "hello");
        let custom_probe: StreamRequestProbe = serde_json::from_str(&custom).unwrap();
        assert_eq!(custom_probe.provider_profile_id, "profile_custom");
    }

    #[test]
    fn request_includes_per_turn_model_override() {
        let mut state = State::default();
        let raw = chat_request_json(&state, "hello");
        let probe: StreamRequestProbe = serde_json::from_str(&raw).unwrap();
        assert_eq!(probe.model.as_deref(), Some("gpt-4.1"));

        state.turn_model = rune::TextEdit::new("gpt-4o-mini");
        let overridden = chat_request_json(&state, "hello");
        let overridden_probe: StreamRequestProbe = serde_json::from_str(&overridden).unwrap();
        assert_eq!(overridden_probe.model.as_deref(), Some("gpt-4o-mini"));

        state.provider = 4;
        state.turn_model = rune::TextEdit::new("");
        let opencode = chat_request_json(&state, "hello");
        let opencode_probe: StreamRequestProbe = serde_json::from_str(&opencode).unwrap();
        assert!(opencode_probe.model.is_none());
    }

    #[test]
    fn begin_turn_stream_header_shows_resolved_model() {
        let mut state = State::default();
        state.prompt = rune::TextEdit::new("hello");
        state.turn_model = rune::TextEdit::new("gpt-4o-mini");
        begin_turn(&mut state);
        assert!(state.stream.contains("→ OpenAI · gpt-4o-mini · streaming"));
    }

    #[test]
    fn empty_prompt_refuses_to_start_a_turn() {
        let mut state = State::default();
        begin_turn(&mut state);
        assert!(!state.streaming);
        assert!(state.prompt.text.is_empty());
        assert!(state.status_line.contains("Type a message"));
        assert!(!state.stream.contains("error prompt"));
    }

    #[test]
    fn empty_custom_fields_refuse_to_start_a_turn() {
        let mut state = State::default();
        state.provider = 6;
        state.prompt = rune::TextEdit::new("hello");
        begin_turn(&mut state);
        assert!(!state.streaming);
        assert!(state.status_line.contains("error custom"));
        assert!(!state.stream.contains("error custom"));
    }

    #[test]
    fn second_send_includes_prior_turn_messages() {
        #[derive(Deserialize)]
        struct MessageProbe {
            role: String,
            content: String,
        }
        #[derive(Deserialize)]
        struct RequestProbe {
            #[serde(rename = "sessionId")]
            session_id: String,
            messages: Vec<MessageProbe>,
        }

        let mut state = State::default();
        state.chat_history = vec![
            ChatTurn {
                role: "user".into(),
                content: "first".into(),
            },
            ChatTurn {
                role: "assistant".into(),
                content: "ack".into(),
            },
        ];
        let raw = chat_request_json(&state, "second");
        let probe: RequestProbe = serde_json::from_str(&raw).unwrap();
        assert_eq!(probe.session_id, "ses_agent_1");
        assert_eq!(probe.messages.len(), 3);
        assert_eq!(probe.messages[0].role, "user");
        assert_eq!(probe.messages[0].content, "first");
        assert_eq!(probe.messages[1].role, "assistant");
        assert_eq!(probe.messages[1].content, "ack");
        assert_eq!(probe.messages[2].role, "user");
        assert_eq!(probe.messages[2].content, "second");
    }

    #[test]
    fn resume_helper_rebuilds_history_and_stream() {
        let mut state = State::default();
        apply_resumed_turns(
            &mut state,
            vec![
                ChatTurn {
                    role: "user".into(),
                    content: "hi".into(),
                },
                ChatTurn {
                    role: "assistant".into(),
                    content: "hello".into(),
                },
            ],
        );
        assert_eq!(state.chat_history.len(), 2);
        assert!(state.stream.contains("You: hi"));
        assert!(state.stream.contains("hello"));
    }

    #[test]
    fn done_commits_assistant_into_history() {
        let mut state = State::default();
        state.streaming = true;
        state.chat_history.push(ChatTurn {
            role: "user".into(),
            content: "hi".into(),
        });
        apply_event(
            &mut state,
            &serde_json::from_str(
                r#"{"type":"delta","sessionId":"s","agentId":"agent_1","text":"Yo"}"#,
            )
            .unwrap(),
        );
        apply_event(
            &mut state,
            &serde_json::from_str(
                r#"{"type":"done","sessionId":"s","agentId":"agent_1","finishReason":"stop"}"#,
            )
            .unwrap(),
        );
        assert_eq!(state.chat_history.len(), 2);
        assert_eq!(state.chat_history[1].role, "assistant");
        assert_eq!(state.chat_history[1].content, "Yo");
        assert!(state.turn_assistant.is_empty());
    }

    #[test]
    fn new_chat_mints_fresh_session_and_clears_memory() {
        let mut state = State::default();
        let previous = state.session_id.clone();
        state.stream = "You: hi\nhello\n".into();
        state.chat_history = vec![
            ChatTurn {
                role: "user".into(),
                content: "hi".into(),
            },
            ChatTurn {
                role: "assistant".into(),
                content: "hello".into(),
            },
        ];
        state.turn_assistant = "partial".into();
        state.streaming = true;

        new_chat(&mut state);

        assert!(state.stream.is_empty());
        assert!(state.chat_history.is_empty());
        assert!(state.turn_assistant.is_empty());
        assert!(!state.streaming);
        assert_ne!(state.session_id, previous);
        assert!(session_belongs_to_agent(&state.session_id, "agent_1"));
        assert!(state.session_id.starts_with("ses_agent_1_"));

        // Sync must keep the new-chat id so the next send does not revive the old session.
        sync_session_id(&mut state);
        assert!(state.session_id.starts_with("ses_agent_1_"));
        assert_ne!(state.session_id, previous);

        #[derive(Deserialize)]
        struct MessageProbe {
            role: String,
            content: String,
        }
        #[derive(Deserialize)]
        struct RequestProbe {
            #[serde(rename = "sessionId")]
            session_id: String,
            messages: Vec<MessageProbe>,
        }
        let raw = chat_request_json(&state, "fresh");
        let probe: RequestProbe = serde_json::from_str(&raw).unwrap();
        assert_eq!(probe.session_id, state.session_id);
        assert_eq!(probe.messages.len(), 1);
        assert_eq!(probe.messages[0].role, "user");
        assert_eq!(probe.messages[0].content, "fresh");
    }

    #[test]
    fn select_agent_returns_to_default_session_id() {
        let mut state = State::default();
        // Invalid URL so resume_session returns before spawning a network thread.
        state.worker_url = "http://example.com".into();
        new_chat(&mut state);
        assert!(state.session_id.starts_with("ses_agent_1_"));

        select_agent(&mut state, 0);
        assert_eq!(state.session_id, "ses_agent_1");
    }

    #[test]
    fn switch_session_keeps_picked_id_and_clears_memory() {
        let mut state = State::default();
        state.worker_url = "http://example.com".into();
        state.stream = "You: old\n".into();
        state.chat_history.push(ChatTurn {
            role: "user".into(),
            content: "old".into(),
        });
        switch_session(&mut state, "ses_agent_1_42".into());
        assert_eq!(state.session_id, "ses_agent_1_42");
        assert!(state.stream.is_empty());
        assert!(state.chat_history.is_empty());
        assert_eq!(state.screen, 0);
    }

    #[test]
    fn switch_session_ignores_another_agents_id() {
        let mut state = State::default();
        state.worker_url = "http://example.com".into();
        let previous = state.session_id.clone();
        switch_session(&mut state, "ses_agent_2".into());
        assert_eq!(state.session_id, previous);
        assert!(state.status_line.contains("another agent"));
    }

    #[test]
    fn agent_msg_renders_in_stream_and_drawer_once() {
        let mut state = State::default();
        let event: BotBoxEvent = serde_json::from_str(
            r#"{"type":"agent_msg","fromAgentId":"agent_1","toAgentId":"agent_2","messageId":"msg_1","body":"handoff","createdAt":"2026-12-16T00:00:00.000Z"}"#,
        )
        .unwrap();
        apply_event(&mut state, &event);
        apply_event(&mut state, &event);
        assert!(state.stream.contains("[msg agent_1 → agent_2] handoff"));
        assert_eq!(state.messages_items.len(), 1);
        assert_eq!(state.messages_items[0].message_id, "msg_1");
    }

    #[test]
    fn select_agent_reseeds_message_form() {
        let mut state = State::default();
        state.worker_url = "http://example.com".into();
        select_agent(&mut state, 1);
        assert_eq!(state.messages_from.text, "agent_2");
        assert_eq!(state.messages_to.text, "agent_1");
    }
}
