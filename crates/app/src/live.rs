//! Live `/v1/sessions/ws` client. Queue, agent-message, file, and runner events
//! arrive here; chat tokens stay on the SSE stream.

use std::io::{Read, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use rune::Waker;

use crate::State;
use crate::protocol::BotBoxEvent;
use crate::stream::{WorkerEndpoint, parse_worker_url};

const WS_GUID: &str = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const MAX_BACKOFF_MS: u64 = 8_000;

static GENERATION: AtomicU64 = AtomicU64::new(1);
static KEY_SEQ: AtomicU64 = AtomicU64::new(1);

enum LiveNote {
    Connected,
    Event(BotBoxEvent),
}

struct LiveInbox {
    notes: Vec<LiveNote>,
    waker: Option<Waker>,
    started: bool,
    worker_url: String,
    team_id: String,
}

static LIVE: Mutex<LiveInbox> = Mutex::new(LiveInbox {
    notes: Vec::new(),
    waker: None,
    started: false,
    worker_url: String::new(),
    team_id: String::new(),
});

pub fn install_waker(waker: Waker) {
    if let Ok(mut inbox) = LIVE.lock() {
        inbox.waker = Some(waker);
    }
}

/// Start or retarget the background socket when the worker URL or team changes.
pub fn sync(state: &mut State) {
    let endpoint = match parse_worker_url(&state.worker_url) {
        Ok(endpoint) => endpoint,
        Err(_) => return,
    };
    let mut spawn = false;
    if let Ok(mut inbox) = LIVE.lock() {
        if inbox.worker_url != state.worker_url || inbox.team_id != state.team_id {
            inbox.worker_url = state.worker_url.clone();
            inbox.team_id = state.team_id.clone();
            GENERATION.fetch_add(1, Ordering::Relaxed);
        }
        if !inbox.started {
            inbox.started = true;
            spawn = true;
        }
    }
    if spawn {
        std::thread::spawn(move || run_live(endpoint));
    }
}

pub fn poll(state: &mut State) -> bool {
    let notes = match LIVE.lock() {
        Ok(mut inbox) => std::mem::take(&mut inbox.notes),
        Err(_) => return false,
    };
    if notes.is_empty() {
        return false;
    }
    for note in notes {
        match note {
            LiveNote::Connected => {
                crate::queue::refresh(state);
                if state.messages_open {
                    crate::messages::refresh(state);
                }
                if state.sessions_open {
                    crate::sessions::refresh(state);
                }
            }
            LiveNote::Event(event) => apply_live_event(state, &event),
        }
    }
    true
}

/// Chat tokens stay on SSE so a broadcast of the same delta cannot double-append.
pub fn apply_live_event(state: &mut State, event: &BotBoxEvent) {
    match event {
        BotBoxEvent::Delta { .. }
        | BotBoxEvent::ToolCall { .. }
        | BotBoxEvent::Done { .. }
        | BotBoxEvent::Error { .. }
        | BotBoxEvent::FileChunk { .. } => {}
        other => crate::stream::apply_event(state, other),
    }
}

fn run_live(mut endpoint: WorkerEndpoint) {
    let mut attempt = 0u32;
    loop {
        let generation = GENERATION.load(Ordering::Relaxed);
        let (worker_url, team_id) = match LIVE.lock() {
            Ok(inbox) => (inbox.worker_url.clone(), inbox.team_id.clone()),
            Err(_) => return,
        };
        if let Ok(parsed) = parse_worker_url(&worker_url) {
            endpoint = parsed;
        }
        match connect_and_read(&endpoint, &team_id, generation) {
            Ok(()) => attempt = 0,
            Err(_) => {
                attempt = attempt.saturating_add(1);
            }
        }
        if GENERATION.load(Ordering::Relaxed) != generation {
            attempt = 0;
            continue;
        }
        std::thread::sleep(backoff(attempt.max(1)));
    }
}

fn backoff(attempt: u32) -> Duration {
    let shift = attempt.saturating_sub(1).min(5);
    let ms = 250u64.saturating_mul(1 << shift).min(MAX_BACKOFF_MS);
    Duration::from_millis(ms)
}

fn connect_and_read(
    endpoint: &WorkerEndpoint,
    team_id: &str,
    generation: u64,
) -> Result<(), String> {
    let addr = format!("{}:{}", endpoint.host, endpoint.port);
    let mut targets = addr.to_socket_addrs().map_err(|err| err.to_string())?;
    let target = targets.next().ok_or("worker address did not resolve")?;
    let mut stream = TcpStream::connect_timeout(&target, Duration::from_secs(3))
        .map_err(|err| err.to_string())?;
    stream
        .set_read_timeout(Some(Duration::from_secs(20)))
        .map_err(|err| err.to_string())?;
    stream
        .set_write_timeout(Some(Duration::from_secs(5)))
        .map_err(|err| err.to_string())?;

    let key = websocket_key();
    let host_header = format!("{}:{}", endpoint.host, endpoint.port);
    let path = format!("/v1/sessions/ws?team={}", url_encode(team_id));
    let request = format!(
        "GET {path} HTTP/1.1\r\nHost: {host_header}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n"
    );
    stream
        .write_all(request.as_bytes())
        .map_err(|err| err.to_string())?;

    let mut raw = Vec::new();
    loop {
        if find_header_end(&raw).is_some() {
            break;
        }
        if raw.len() > 16_384 {
            return Err("websocket headers too large".into());
        }
        if !read_some(&mut stream, &mut raw)? {
            return Err("websocket closed before headers".into());
        }
    }
    let header_end = find_header_end(&raw).ok_or("websocket response had no headers")?;
    let header_text = String::from_utf8_lossy(&raw[..header_end]).to_string();
    let status = header_text.lines().next().unwrap_or("");
    if !status.contains(" 101 ") && !status.ends_with(" 101") {
        return Err(format!("websocket HTTP {status}"));
    }
    let expected = websocket_accept(&key);
    let accept_ok = header_text.lines().any(|line| {
        let lower = line.to_ascii_lowercase();
        lower.starts_with("sec-websocket-accept:")
            && line.split_once(':').map(|(_, value)| value.trim()) == Some(expected.as_str())
    });
    if !accept_ok {
        return Err("websocket accept mismatch".into());
    }
    let mut pending = raw[header_end + 4..].to_vec();
    note(LiveNote::Connected);

    loop {
        if GENERATION.load(Ordering::Relaxed) != generation {
            let _ = write_close(&mut stream);
            return Ok(());
        }
        match read_frame(&mut stream, &mut pending)? {
            Frame::Text(text) => {
                if let Ok(event) = serde_json::from_str::<BotBoxEvent>(&text) {
                    note(LiveNote::Event(event));
                }
            }
            Frame::Ping(payload) => write_pong(&mut stream, &payload)?,
            Frame::Pong => {}
            Frame::Close => return Ok(()),
            Frame::Ignore => {}
        }
    }
}

enum Frame {
    Text(String),
    Ping(Vec<u8>),
    Pong,
    Close,
    Ignore,
}

fn read_frame(stream: &mut TcpStream, pending: &mut Vec<u8>) -> Result<Frame, String> {
    loop {
        if let Some(frame) = decode_frame(pending)? {
            return Ok(frame);
        }
        if pending.len() > 1_000_000 {
            return Err("websocket frame too large".into());
        }
        match read_some(stream, pending) {
            Ok(true) => {}
            Ok(false) => return Err("websocket closed".into()),
            Err(err) => return Err(err),
        }
    }
}

fn decode_frame(pending: &mut Vec<u8>) -> Result<Option<Frame>, String> {
    if pending.len() < 2 {
        return Ok(None);
    }
    let b0 = pending[0];
    let b1 = pending[1];
    let opcode = b0 & 0x0f;
    let masked = b1 & 0x80 != 0;
    let mut len = (b1 & 0x7f) as usize;
    let mut offset = 2usize;
    if len == 126 {
        if pending.len() < 4 {
            return Ok(None);
        }
        len = u16::from_be_bytes([pending[2], pending[3]]) as usize;
        offset = 4;
    } else if len == 127 {
        if pending.len() < 10 {
            return Ok(None);
        }
        let wide = u64::from_be_bytes(pending[2..10].try_into().unwrap_or([0; 8]));
        if wide > 1_000_000 {
            return Err("websocket frame too large".into());
        }
        len = wide as usize;
        offset = 10;
    }
    let mask_len = if masked { 4 } else { 0 };
    let total = offset + mask_len + len;
    if pending.len() < total {
        return Ok(None);
    }
    let mut payload = pending[offset + mask_len..total].to_vec();
    if masked {
        let mask = [
            pending[offset],
            pending[offset + 1],
            pending[offset + 2],
            pending[offset + 3],
        ];
        for (i, byte) in payload.iter_mut().enumerate() {
            *byte ^= mask[i % 4];
        }
    }
    pending.drain(..total);
    Ok(Some(match opcode {
        0x1 => Frame::Text(String::from_utf8(payload).map_err(|err| err.to_string())?),
        0x8 => Frame::Close,
        0x9 => Frame::Ping(payload),
        0xA => Frame::Pong,
        _ => Frame::Ignore,
    }))
}

fn write_pong(stream: &mut TcpStream, payload: &[u8]) -> Result<(), String> {
    write_client_frame(stream, 0xA, payload)
}

fn write_close(stream: &mut TcpStream) -> Result<(), String> {
    write_client_frame(stream, 0x8, &[])
}

fn write_client_frame(stream: &mut TcpStream, opcode: u8, payload: &[u8]) -> Result<(), String> {
    let mut frame = Vec::with_capacity(6 + payload.len());
    frame.push(0x80 | opcode);
    let mask = client_mask();
    if payload.len() < 126 {
        frame.push(0x80 | payload.len() as u8);
    } else {
        return Err("client control frame too large".into());
    }
    frame.extend_from_slice(&mask);
    for (i, byte) in payload.iter().enumerate() {
        frame.push(byte ^ mask[i % 4]);
    }
    stream.write_all(&frame).map_err(|err| err.to_string())
}

fn client_mask() -> [u8; 4] {
    let n = KEY_SEQ.fetch_add(1, Ordering::Relaxed);
    [
        (n & 0xff) as u8,
        ((n >> 8) & 0xff) as u8,
        ((n >> 16) & 0xff) as u8,
        ((n >> 24) & 0xff) as u8,
    ]
}

fn websocket_key() -> String {
    let seq = KEY_SEQ.fetch_add(1, Ordering::Relaxed);
    let ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let mut raw = [0u8; 16];
    raw[..8].copy_from_slice(&ms.to_le_bytes());
    raw[8..].copy_from_slice(&seq.to_le_bytes());
    b64_encode(&raw)
}

pub fn websocket_accept(key: &str) -> String {
    let mut input = key.as_bytes().to_vec();
    input.extend_from_slice(WS_GUID.as_bytes());
    b64_encode(&sha1(&input))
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
            Ok(true)
        }
        Err(err) => Err(err.to_string()),
    }
}

fn find_header_end(buf: &[u8]) -> Option<usize> {
    buf.windows(4).position(|window| window == b"\r\n\r\n")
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

fn note(item: LiveNote) {
    let waker = match LIVE.lock() {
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

fn sha1(data: &[u8]) -> [u8; 20] {
    let mut h0: u32 = 0x67452301;
    let mut h1: u32 = 0xEFCDAB89;
    let mut h2: u32 = 0x98BADCFE;
    let mut h3: u32 = 0x10325476;
    let mut h4: u32 = 0xC3D2E1F0;
    let bit_len = (data.len() as u64).saturating_mul(8);
    let mut buf = data.to_vec();
    buf.push(0x80);
    while buf.len() % 64 != 56 {
        buf.push(0);
    }
    buf.extend_from_slice(&bit_len.to_be_bytes());
    for chunk in buf.chunks_exact(64) {
        let mut w = [0u32; 80];
        for i in 0..16 {
            w[i] = u32::from_be_bytes(chunk[i * 4..i * 4 + 4].try_into().unwrap_or([0; 4]));
        }
        for i in 16..80 {
            w[i] = (w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16]).rotate_left(1);
        }
        let mut a = h0;
        let mut b = h1;
        let mut c = h2;
        let mut d = h3;
        let mut e = h4;
        for i in 0..80 {
            let (f, k) = match i {
                0..=19 => ((b & c) | ((!b) & d), 0x5A827999),
                20..=39 => (b ^ c ^ d, 0x6ED9EBA1),
                40..=59 => ((b & c) | (b & d) | (c & d), 0x8F1BBCDC),
                _ => (b ^ c ^ d, 0xCA62C1D6),
            };
            let temp = a
                .rotate_left(5)
                .wrapping_add(f)
                .wrapping_add(e)
                .wrapping_add(k)
                .wrapping_add(w[i]);
            e = d;
            d = c;
            c = b.rotate_left(30);
            b = a;
            a = temp;
        }
        h0 = h0.wrapping_add(a);
        h1 = h1.wrapping_add(b);
        h2 = h2.wrapping_add(c);
        h3 = h3.wrapping_add(d);
        h4 = h4.wrapping_add(e);
    }
    let mut out = [0u8; 20];
    out[0..4].copy_from_slice(&h0.to_be_bytes());
    out[4..8].copy_from_slice(&h1.to_be_bytes());
    out[8..12].copy_from_slice(&h2.to_be_bytes());
    out[12..16].copy_from_slice(&h3.to_be_bytes());
    out[16..20].copy_from_slice(&h4.to_be_bytes());
    out
}

fn b64_encode(data: &[u8]) -> String {
    const TABLE: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::new();
    let mut i = 0;
    while i < data.len() {
        let b0 = data[i];
        let b1 = if i + 1 < data.len() { data[i + 1] } else { 0 };
        let b2 = if i + 2 < data.len() { data[i + 2] } else { 0 };
        out.push(TABLE[(b0 >> 2) as usize] as char);
        out.push(TABLE[(((b0 & 0x03) << 4) | (b1 >> 4)) as usize] as char);
        if i + 1 < data.len() {
            out.push(TABLE[(((b1 & 0x0f) << 2) | (b2 >> 6)) as usize] as char);
        } else {
            out.push('=');
        }
        if i + 2 < data.len() {
            out.push(TABLE[(b2 & 0x3f) as usize] as char);
        } else {
            out.push('=');
        }
        i += 3;
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn websocket_accept_matches_rfc_sample() {
        assert_eq!(
            websocket_accept("dGhlIHNhbXBsZSBub25jZQ=="),
            "s3pPLMBiTxaQ9kYGzzhZRbK+xOo="
        );
    }

    #[test]
    fn decode_unmasked_text_frame() {
        let payload = br#"{"type":"runner_status"}"#;
        let mut frame = vec![0x81, payload.len() as u8];
        frame.extend_from_slice(payload);
        let decoded = decode_frame(&mut frame).unwrap().expect("frame");
        match decoded {
            Frame::Text(text) => assert!(text.contains("runner_status")),
            _ => panic!("expected text"),
        }
        assert!(frame.is_empty());
    }

    #[test]
    fn live_queue_status_opens_drawer_once() {
        let mut state = State::default();
        let event: BotBoxEvent = serde_json::from_str(
            r#"{"type":"queue_status","taskId":"perm_ask","agentId":"agent_1","status":"pending","detail":"bash"}"#,
        )
        .unwrap();
        apply_live_event(&mut state, &event);
        apply_live_event(&mut state, &event);
        assert!(state.queue_open);
        assert_eq!(state.queue_items.len(), 1);
        assert_eq!(state.queue_items[0].task_id, "perm_ask");
    }

    #[test]
    fn live_delta_does_not_append_chat_text() {
        let mut state = State::default();
        let event: BotBoxEvent = serde_json::from_str(
            r#"{"type":"delta","sessionId":"s","agentId":"agent_1","text":"Hi"}"#,
        )
        .unwrap();
        apply_live_event(&mut state, &event);
        assert!(state.stream.is_empty());
    }

    #[test]
    fn backoff_caps_at_eight_seconds() {
        assert_eq!(backoff(1), Duration::from_millis(250));
        assert_eq!(backoff(8), Duration::from_millis(MAX_BACKOFF_MS));
    }
}
