//! Marketplace list/install over the same loopback/LAN worker URL as chat.

use std::io::{Read, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::sync::Mutex;
use std::time::Duration;

use rune::{TextEdit, Waker};
use serde::Deserialize;

use crate::stream::{parse_worker_url, WorkerEndpoint};
use crate::State;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MarketListing {
    pub id: String,
    pub slug: String,
    pub title: String,
    pub summary: String,
    pub category: String,
}

impl MarketListing {
    pub fn is_plugin(&self) -> bool {
        self.category == "plugins"
    }

    pub fn is_skill(&self) -> bool {
        self.category == "skills"
    }

    pub fn needs_agent_target(&self) -> bool {
        self.is_plugin() || self.is_skill()
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct InstalledAgent {
    pub id: String,
    pub label: String,
    pub provider_profile_id: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct InstalledPlugin {
    pub slug: String,
    pub label: String,
    pub agent_id: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct InstalledSkill {
    pub slug: String,
    pub label: String,
    pub agent_id: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MarketSubmission {
    pub id: String,
    pub slug: String,
    pub title: String,
    pub summary: String,
    pub category: String,
    pub status: String,
}

impl MarketSubmission {
    pub fn is_pending(&self) -> bool {
        self.status == "pending"
    }

    pub fn kind_label(&self) -> &'static str {
        match self.category.as_str() {
            "plugins" => "Plugin",
            "skills" => "Skill",
            _ => "Agent",
        }
    }
}

#[derive(Deserialize)]
struct ListingDto {
    id: String,
    slug: String,
    title: String,
    summary: String,
    #[serde(default)]
    category: String,
}

#[derive(Deserialize)]
struct ListResponse {
    items: Vec<ListingDto>,
}

#[derive(Deserialize)]
struct SubmissionDto {
    id: String,
    slug: String,
    title: String,
    summary: String,
    #[serde(default)]
    category: String,
    #[serde(default)]
    status: String,
}

#[derive(Deserialize)]
struct SubmissionsResponse {
    items: Vec<SubmissionDto>,
}

#[derive(Deserialize)]
struct InstallResponse {
    #[serde(default)]
    agent: Option<InstallAgentDto>,
    #[serde(default)]
    plugin: Option<InstallPluginDto>,
    #[serde(default)]
    skill: Option<InstallSkillDto>,
}

#[derive(Deserialize)]
struct InstallAgentDto {
    id: String,
    label: String,
    #[serde(rename = "providerProfileId")]
    provider_profile_id: String,
}

#[derive(Deserialize)]
struct InstallPluginDto {
    slug: String,
    label: String,
    #[serde(rename = "agentId")]
    agent_id: String,
}

#[derive(Deserialize)]
struct InstallSkillDto {
    slug: String,
    label: String,
    #[serde(rename = "agentId")]
    agent_id: String,
}

enum MarketNote {
    Listings(Vec<MarketListing>),
    Submissions(Vec<MarketSubmission>),
    Installed(InstalledAgent),
    PluginInstalled(InstalledPlugin),
    SkillInstalled(InstalledSkill),
    Submitted(MarketSubmission),
    Reviewed(MarketSubmission),
    Failed(String),
}

struct MarketInbox {
    notes: Vec<MarketNote>,
    waker: Option<Waker>,
    busy: bool,
}

static MARKET: Mutex<MarketInbox> = Mutex::new(MarketInbox {
    notes: Vec::new(),
    waker: None,
    busy: false,
});

pub fn install_waker(waker: Waker) {
    if let Ok(mut inbox) = MARKET.lock() {
        inbox.waker = Some(waker);
    }
}

pub fn poll(state: &mut State) -> bool {
    let notes = match MARKET.lock() {
        Ok(mut inbox) => {
            let notes = std::mem::take(&mut inbox.notes);
            if notes.iter().any(|note| {
                matches!(
                    note,
                    MarketNote::Listings(_)
                        | MarketNote::Submissions(_)
                        | MarketNote::Installed(_)
                        | MarketNote::PluginInstalled(_)
                        | MarketNote::SkillInstalled(_)
                        | MarketNote::Submitted(_)
                        | MarketNote::Reviewed(_)
                        | MarketNote::Failed(_)
                )
            }) {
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
            MarketNote::Listings(items) => {
                state.market_listings = items;
                state.market_status = if state.market_listings.is_empty() {
                    "No listings".into()
                } else {
                    format!("{} listings", state.market_listings.len())
                };
            }
            MarketNote::Submissions(items) => {
                state.market_submissions = items;
                let pending = state
                    .market_submissions
                    .iter()
                    .filter(|row| row.is_pending())
                    .count();
                if pending > 0 {
                    state.market_status = format!(
                        "{} listings · {} pending",
                        state.market_listings.len(),
                        pending
                    );
                }
            }
            MarketNote::Submitted(submission) => {
                if !state
                    .market_submissions
                    .iter()
                    .any(|row| row.id == submission.id)
                {
                    state.market_submissions.push(submission.clone());
                }
                state.market_submit_title = TextEdit::new("");
                state.market_submit_summary = TextEdit::new("");
                state.market_submit_body = TextEdit::new("");
                state.market_status = format!("Submitted {}", submission.title);
            }
            MarketNote::Reviewed(submission) => {
                if let Some(row) = state
                    .market_submissions
                    .iter_mut()
                    .find(|row| row.id == submission.id)
                {
                    *row = submission.clone();
                }
                state.market_status = format!(
                    "{} {}",
                    if submission.status == "approved" {
                        "Approved"
                    } else {
                        "Rejected"
                    },
                    submission.title
                );
                if submission.status == "approved" {
                    refresh(state);
                }
            }
            MarketNote::Installed(agent) => {
                if !state.agents.iter().any(|row| row.id == agent.id) {
                    state.agents.push(crate::AgentEntry {
                        id: agent.id.clone(),
                        label: agent.label.clone(),
                        provider_profile_id: agent.provider_profile_id.clone(),
                        workspace_path: format!("~/BotBox/Agents/{}", agent.id),
                    });
                }
                if let Some(index) = state.agents.iter().position(|row| row.id == agent.id) {
                    state.agent_index = index;
                }
                state.screen = 0;
                state.market_status = format!("Installed {}", agent.label);
                state.stream.push_str(&format!(
                    "\nmarketplace installed {} ({})\n",
                    agent.label, agent.id
                ));
            }
            MarketNote::PluginInstalled(plugin) => {
                state.market_status = format!(
                    "Plugin {} → {}",
                    plugin.label, plugin.agent_id
                );
                state.stream.push_str(&format!(
                    "\nmarketplace plugin {} installed on {} (.opencode/plugins/{})\n",
                    plugin.label, plugin.agent_id, plugin.slug
                ));
            }
            MarketNote::SkillInstalled(skill) => {
                state.market_status = format!("Skill {} → {}", skill.label, skill.agent_id);
                state.stream.push_str(&format!(
                    "\nmarketplace skill {} installed on {} (.opencode/skills/{})\n",
                    skill.label, skill.agent_id, skill.slug
                ));
            }
            MarketNote::Failed(message) => {
                state.market_status = format!("error: {message}");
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
            state.market_status = format!("error url: {message}");
            return;
        }
    };
    set_busy(true);
    state.market_status = "Loading…".into();
    std::thread::spawn(move || {
        match http_json(&endpoint, "GET", "/v1/marketplace/listings", None) {
            Ok(raw) => match serde_json::from_str::<ListResponse>(&raw) {
                Ok(body) => {
                    note(MarketNote::Listings(
                        body.items
                            .into_iter()
                            .map(|item| MarketListing {
                                id: item.id,
                                slug: item.slug,
                                title: item.title,
                                summary: item.summary,
                                category: if item.category.is_empty() {
                                    "agents".into()
                                } else {
                                    item.category
                                },
                            })
                            .collect(),
                    ));
                    match http_json(
                        &endpoint,
                        "GET",
                        "/v1/marketplace/submissions?status=pending",
                        None,
                    ) {
                        Ok(sub_raw) => match serde_json::from_str::<SubmissionsResponse>(&sub_raw)
                        {
                            Ok(subs) => note(MarketNote::Submissions(
                                subs.items
                                    .into_iter()
                                    .map(|item| MarketSubmission {
                                        id: item.id,
                                        slug: item.slug,
                                        title: item.title,
                                        summary: item.summary,
                                        category: if item.category.is_empty() {
                                            "agents".into()
                                        } else {
                                            item.category
                                        },
                                        status: if item.status.is_empty() {
                                            "pending".into()
                                        } else {
                                            item.status
                                        },
                                    })
                                    .collect(),
                            )),
                            Err(err) => note(MarketNote::Failed(err.to_string())),
                        },
                        Err(err) => note(MarketNote::Failed(err)),
                    }
                }
                Err(err) => note(MarketNote::Failed(err.to_string())),
            },
            Err(err) => note(MarketNote::Failed(err)),
        }
    });
}

fn slugify(title: &str) -> String {
    let mut out = String::new();
    let mut dash = false;
    for ch in title.chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_lowercase());
            dash = false;
        } else if !out.is_empty() && !dash {
            out.push('-');
            dash = true;
        }
    }
    while out.ends_with('-') {
        out.pop();
    }
    out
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

pub fn submit(state: &mut State) {
    if is_busy() {
        return;
    }
    let title = state.market_submit_title.text.trim().to_string();
    let summary = state.market_submit_summary.text.trim().to_string();
    let body = state.market_submit_body.text.trim().to_string();
    if title.is_empty() || summary.is_empty() || body.is_empty() {
        state.market_status = "error: title, summary, and body required".into();
        return;
    }
    let slug = slugify(&title);
    if slug.is_empty() {
        state.market_status = "error: title must yield a slug".into();
        return;
    }
    let endpoint = match parse_worker_url(&state.worker_url) {
        Ok(endpoint) => endpoint,
        Err(message) => {
            state.market_status = format!("error url: {message}");
            return;
        }
    };
    let payload = match state.market_submit_category {
        1 => format!(
            r#"{{"slug":"{slug}","title":"{}","summary":"{}","category":"plugins","files":[{{"path":"index.ts","content":"{}"}}]}}"#,
            escape_json(&title),
            escape_json(&summary),
            escape_json(&body),
        ),
        2 => {
            let skill_md = if body.contains("---") {
                body.clone()
            } else {
                format!(
                    "---\nname: {title}\ndescription: {summary}\n---\n\n{body}\n"
                )
            };
            format!(
                r#"{{"slug":"{slug}","title":"{}","summary":"{}","category":"skills","files":[{{"path":"SKILL.md","content":"{}"}}]}}"#,
                escape_json(&title),
                escape_json(&summary),
                escape_json(&skill_md),
            )
        }
        _ => format!(
            r#"{{"slug":"{slug}","title":"{}","summary":"{}","category":"agents","instructions":"{}","defaultProviderProfileId":"{}"}}"#,
            escape_json(&title),
            escape_json(&summary),
            escape_json(&body),
            State::provider_profile_id(state.provider),
        ),
    };
    set_busy(true);
    state.market_status = "Submitting…".into();
    let operator_token = state.operator_token.text.trim().to_string();
    std::thread::spawn(move || {
        match http_json_auth(
            &endpoint,
            "POST",
            "/v1/marketplace/submissions",
            Some(payload.as_bytes()),
            Some(operator_token.as_str()),
        ) {
            Ok(raw) => match serde_json::from_str::<SubmissionDto>(&raw) {
                Ok(item) => note(MarketNote::Submitted(MarketSubmission {
                    id: item.id,
                    slug: item.slug,
                    title: item.title,
                    summary: item.summary,
                    category: if item.category.is_empty() {
                        "agents".into()
                    } else {
                        item.category
                    },
                    status: if item.status.is_empty() {
                        "pending".into()
                    } else {
                        item.status
                    },
                })),
                Err(err) => note(MarketNote::Failed(err.to_string())),
            },
            Err(err) => note(MarketNote::Failed(err)),
        }
    });
}

pub fn approve_submission(state: &mut State, submission_id: String) {
    review_submission(state, submission_id, "approve");
}

pub fn reject_submission(state: &mut State, submission_id: String) {
    review_submission(state, submission_id, "reject");
}

fn review_submission(state: &mut State, submission_id: String, action: &str) {
    if is_busy() || submission_id.is_empty() {
        return;
    }
    let endpoint = match parse_worker_url(&state.worker_url) {
        Ok(endpoint) => endpoint,
        Err(message) => {
            state.market_status = format!("error url: {message}");
            return;
        }
    };
    set_busy(true);
    state.market_status = if action == "approve" {
        "Approving…".into()
    } else {
        "Rejecting…".into()
    };
    let path = format!(
        "/v1/marketplace/submissions/{}/{action}",
        encode_path_segment(&submission_id)
    );
    let approve = action == "approve";
    let operator_token = state.operator_token.text.trim().to_string();
    std::thread::spawn(move || {
        match http_json_auth(
            &endpoint,
            "POST",
            &path,
            Some(b"{}"),
            Some(operator_token.as_str()),
        ) {
            Ok(raw) => {
                let dto = if approve {
                    #[derive(Deserialize)]
                    struct ApproveResponse {
                        submission: SubmissionDto,
                    }
                    serde_json::from_str::<ApproveResponse>(&raw).map(|body| body.submission)
                } else {
                    serde_json::from_str::<SubmissionDto>(&raw)
                };
                match dto {
                    Ok(item) => note(MarketNote::Reviewed(MarketSubmission {
                        id: item.id,
                        slug: item.slug,
                        title: item.title,
                        summary: item.summary,
                        category: if item.category.is_empty() {
                            "agents".into()
                        } else {
                            item.category
                        },
                        status: if item.status.is_empty() {
                            if approve {
                                "approved".into()
                            } else {
                                "rejected".into()
                            }
                        } else {
                            item.status
                        },
                    })),
                    Err(err) => note(MarketNote::Failed(err.to_string())),
                }
            }
            Err(err) => note(MarketNote::Failed(err)),
        }
    });
}

pub fn install(state: &mut State, listing_id: String) {
    if is_busy() || listing_id.is_empty() {
        return;
    }
    let endpoint = match parse_worker_url(&state.worker_url) {
        Ok(endpoint) => endpoint,
        Err(message) => {
            state.market_status = format!("error url: {message}");
            return;
        }
    };
    let listing = state
        .market_listings
        .iter()
        .find(|row| row.id == listing_id)
        .cloned();
    let team_id = state.team_id.clone();
    let body = if listing.as_ref().is_some_and(|row| row.needs_agent_target()) {
        let agent = match state.agents.get(state.agent_index) {
            Some(agent) => agent,
            None => {
                state.market_status = "error: select an agent first".into();
                return;
            }
        };
        format!(
            r#"{{"agentId":"{}","teamId":"{}"}}"#,
            agent.id, team_id
        )
    } else {
        format!(r#"{{"teamId":"{team_id}"}}"#)
    };
    set_busy(true);
    state.market_status = "Installing…".into();
    let path = format!(
        "/v1/marketplace/listings/{}/install",
        encode_path_segment(&listing_id)
    );
    std::thread::spawn(move || {
        match http_json(&endpoint, "POST", &path, Some(body.as_bytes())) {
            Ok(raw) => match serde_json::from_str::<InstallResponse>(&raw) {
                Ok(body) => {
                    if let Some(plugin) = body.plugin {
                        note(MarketNote::PluginInstalled(InstalledPlugin {
                            slug: plugin.slug,
                            label: plugin.label,
                            agent_id: plugin.agent_id,
                        }));
                    } else if let Some(skill) = body.skill {
                        note(MarketNote::SkillInstalled(InstalledSkill {
                            slug: skill.slug,
                            label: skill.label,
                            agent_id: skill.agent_id,
                        }));
                    } else if let Some(agent) = body.agent {
                        note(MarketNote::Installed(InstalledAgent {
                            id: agent.id,
                            label: agent.label,
                            provider_profile_id: agent.provider_profile_id,
                        }));
                    } else {
                        note(MarketNote::Failed("empty install response".into()));
                    }
                }
                Err(err) => note(MarketNote::Failed(err.to_string())),
            },
            Err(err) => note(MarketNote::Failed(err)),
        }
    });
}

fn is_busy() -> bool {
    MARKET.lock().map(|inbox| inbox.busy).unwrap_or(true)
}

fn set_busy(busy: bool) {
    if let Ok(mut inbox) = MARKET.lock() {
        inbox.busy = busy;
    }
}

fn note(item: MarketNote) {
    let waker = match MARKET.lock() {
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
    http_json_auth(endpoint, method, path, body, None)
}

fn operator_auth_header(token: Option<&str>) -> String {
    let Some(raw) = token else {
        return String::new();
    };
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.bytes().any(|byte| byte < 0x20) {
        return String::new();
    }
    format!("Authorization: Bearer {trimmed}\r\n")
}

fn http_json_auth(
    endpoint: &WorkerEndpoint,
    method: &str,
    path: &str,
    body: Option<&[u8]>,
    bearer: Option<&str>,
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
    let auth_header = operator_auth_header(bearer);
    let header = format!(
        "{method} {path} HTTP/1.1\r\nHost: {host_header}\r\nContent-Type: application/json\r\nAccept: application/json\r\n{auth_header}Content-Length: {}\r\nConnection: close\r\n\r\n",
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
            return Err("marketplace response too large".into());
        }
    }

    let header_end = raw
        .windows(4)
        .position(|window| window == b"\r\n\r\n")
        .ok_or("marketplace response had no headers")?;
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn path_segment_keeps_slug_safe_chars() {
        assert_eq!(encode_path_segment("research-desk"), "research-desk");
        assert_eq!(encode_path_segment("a b"), "a%20b");
    }

    #[test]
    fn slugify_title() {
        assert_eq!(slugify("Desk Notes"), "desk-notes");
        assert_eq!(slugify("  Cite!! Lite  "), "cite-lite");
    }

    #[test]
    fn operator_header_skips_empty_or_control_tokens() {
        assert!(operator_auth_header(None).is_empty());
        assert!(operator_auth_header(Some("")).is_empty());
        assert!(operator_auth_header(Some("bad\ntoken")).is_empty());
        assert_eq!(
            operator_auth_header(Some(" op-secret ")),
            "Authorization: Bearer op-secret\r\n"
        );
    }
}
