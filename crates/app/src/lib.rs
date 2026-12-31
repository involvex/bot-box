#![forbid(unsafe_code)]

mod agents;
mod avatar;
mod files;
mod live;
mod marketplace;
mod messages;
mod pairing_browser;
mod protocol;
mod queue;
mod sessions;
mod settings;
mod status;
mod stream;
mod teams;
mod view;

use rune::{AppSpec, TextEdit};

pub use messages::MessageEntry;
pub use queue::QueueItem;
pub use sessions::SessionEntry;
pub use view::TITLEBAR_H;
pub use view::view;

pub const TITLE: &str = "Bot Box";

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AgentEntry {
    pub id: String,
    pub label: String,
    pub provider_profile_id: String,
    pub workspace_path: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ChatTurn {
    pub role: String,
    pub content: String,
}

pub struct State {
    /// Selected agent in `agents`.
    pub agent_index: usize,
    /// 0 = chat, 1 = marketplace, 2 = pair, 3 = files, 4 = agent settings, 5 = keys.
    pub screen: usize,
    pub provider: usize,
    /// Custom OpenAI-compatible base URL (secret name only for the key).
    pub custom_base_url: TextEdit,
    pub custom_model: TextEdit,
    pub custom_secret_name: TextEdit,
    /// Optional per-turn model override (`ChatStreamRequest.model`).
    pub turn_model: TextEdit,
    pub stream: String,
    pub prompt: TextEdit,
    /// Active chat session id (`ses_{agentId}` default, or `ses_{agentId}_{…}` after New chat).
    pub session_id: String,
    /// Persisted/replayed chat turns for the current session.
    pub chat_history: Vec<ChatTurn>,
    /// Assistant text accumulated for the in-flight turn.
    pub turn_assistant: String,
    pub queue_open: bool,
    pub queue_items: Vec<QueueItem>,
    pub runner_status: String,
    pub streaming: bool,
    pub worker_url: String,
    /// Loopback/LAN URL for `apps/web` pairing UI (default `http://127.0.0.1:8788`).
    pub pairing_url: String,
    pub pairing_status: String,
    #[cfg(windows)]
    pub pair_slot: Option<rune::NativeView>,
    pub agents: Vec<AgentEntry>,
    pub agent_profiles: Vec<agents::ProfileEntry>,
    pub agent_edit_label: TextEdit,
    pub agent_edit_workspace: TextEdit,
    pub agent_edit_profile_id: String,
    pub agent_status: String,
    pub market_listings: Vec<marketplace::MarketListing>,
    pub market_submissions: Vec<marketplace::MarketSubmission>,
    pub market_status: String,
    /// 0 = agents, 1 = plugins, 2 = skills.
    pub market_submit_category: usize,
    pub market_submit_title: TextEdit,
    pub market_submit_summary: TextEdit,
    pub market_submit_body: TextEdit,
    /// Operator token for marketplace submit/approve/reject (`BOTBOX_OPERATOR_TOKEN`).
    pub operator_token: TextEdit,
    pub team_id: String,
    pub teams: Vec<teams::TeamEntry>,
    pub team_status: String,
    pub files_entries: Vec<files::FileEntry>,
    pub files_prefix: String,
    pub files_status: String,
    pub files_preview_name: String,
    pub files_preview: String,
    pub files_upload_name: TextEdit,
    pub files_upload_body: TextEdit,
    pub files_mkdir_name: TextEdit,
    pub messages_open: bool,
    pub messages_items: Vec<MessageEntry>,
    pub messages_from: TextEdit,
    pub messages_to: TextEdit,
    pub messages_body: TextEdit,
    pub messages_status: String,
    pub sessions_open: bool,
    pub sessions_items: Vec<SessionEntry>,
    pub sessions_status: String,
    pub worker_online: bool,
    pub status_line: String,
    pub settings_status: String,
    pub secret_status: Vec<settings::SecretStatus>,
    pub secret_openai: TextEdit,
    pub secret_kilo: TextEdit,
    pub secret_gemini: TextEdit,
    pub secret_xai: TextEdit,
    pub secret_custom: TextEdit,
    /// Host clock sampled by `avatar::poll`.
    pub avatar_now: f64,
    /// Latest tool name for the selected agent's in-flight turn.
    pub avatar_tool: Option<String>,
    /// Agent that last hit a stream error. Cleared on the next send.
    pub avatar_error_agent: Option<String>,
    /// One-shot hop / glance / startle, if still inside its deadline.
    pub avatar_gesture: Option<avatar::GestureStamp>,
    /// Agent ids that already startled for a pending approval.
    pub avatar_seen_pending: Vec<String>,
}

impl Default for State {
    fn default() -> Self {
        Self {
            agent_index: 0,
            screen: 0,
            provider: 0,
            custom_base_url: TextEdit::new(""),
            custom_model: TextEdit::new(""),
            custom_secret_name: TextEdit::new(""),
            turn_model: TextEdit::new(""),
            stream: String::new(),
            prompt: TextEdit::new(""),
            session_id: "ses_agent_1".into(),
            chat_history: Vec::new(),
            turn_assistant: String::new(),
            queue_open: false,
            queue_items: Vec::new(),
            runner_status: "disconnected".into(),
            streaming: false,
            worker_url: "http://127.0.0.1:8787".into(),
            pairing_url: "http://127.0.0.1:8788".into(),
            pairing_status: "Open Pair to load the local pairing UI".into(),
            #[cfg(windows)]
            pair_slot: None,
            agents: vec![
                AgentEntry {
                    id: "agent_1".into(),
                    label: "Primary".into(),
                    provider_profile_id: "profile_openai".into(),
                    workspace_path: "~/BotBox/Agents/agent_1".into(),
                },
                AgentEntry {
                    id: "agent_2".into(),
                    label: "Research".into(),
                    provider_profile_id: "profile_openai".into(),
                    workspace_path: "~/BotBox/Agents/agent_2".into(),
                },
            ],
            agent_profiles: vec![
                agents::ProfileEntry {
                    id: "profile_openai".into(),
                    label: "OpenAI".into(),
                },
                agents::ProfileEntry {
                    id: "profile_kilo".into(),
                    label: "Kilo Gateway".into(),
                },
                agents::ProfileEntry {
                    id: "profile_gemini".into(),
                    label: "Gemini".into(),
                },
                agents::ProfileEntry {
                    id: "profile_xai".into(),
                    label: "xAI".into(),
                },
                agents::ProfileEntry {
                    id: "profile_opencode-local".into(),
                    label: "OpenCode local".into(),
                },
                agents::ProfileEntry {
                    id: "profile_acp-local".into(),
                    label: "ACP".into(),
                },
                agents::ProfileEntry {
                    id: "profile_custom".into(),
                    label: "Custom".into(),
                },
            ],
            agent_edit_label: TextEdit::new("Primary"),
            agent_edit_workspace: TextEdit::new("~/BotBox/Agents/agent_1"),
            agent_edit_profile_id: "profile_openai".into(),
            agent_status: "Open Agent to edit the selected agent".into(),
            market_listings: Vec::new(),
            market_submissions: Vec::new(),
            market_status: "Open Market to load listings".into(),
            market_submit_category: 0,
            market_submit_title: TextEdit::new(""),
            market_submit_summary: TextEdit::new(""),
            market_submit_body: TextEdit::new(""),
            operator_token: TextEdit::new(""),
            team_id: "global".into(),
            teams: vec![teams::TeamEntry {
                id: "global".into(),
                label: "Global".into(),
            }],
            team_status: "Select a team tunnel".into(),
            files_entries: Vec::new(),
            files_prefix: String::new(),
            files_status: "Open Files to list the selected agent workspace".into(),
            files_preview_name: String::new(),
            files_preview: String::new(),
            files_upload_name: TextEdit::new("note.txt"),
            files_upload_body: TextEdit::new(""),
            files_mkdir_name: TextEdit::new("folder"),
            messages_open: false,
            messages_items: Vec::new(),
            messages_from: TextEdit::new("agent_1"),
            messages_to: TextEdit::new("agent_2"),
            messages_body: TextEdit::new(""),
            messages_status: "Open Messages to load agent messages".into(),
            sessions_open: false,
            sessions_items: Vec::new(),
            sessions_status: "Open Sessions to load saved chats".into(),
            worker_online: false,
            status_line: String::new(),
            settings_status: "Open Settings to check provider keys".into(),
            secret_status: Vec::new(),
            secret_openai: TextEdit::new(""),
            secret_kilo: TextEdit::new(""),
            secret_gemini: TextEdit::new(""),
            secret_xai: TextEdit::new(""),
            secret_custom: TextEdit::new(""),
            avatar_now: 0.0,
            avatar_tool: None,
            avatar_error_agent: None,
            avatar_gesture: None,
            avatar_seen_pending: Vec::new(),
        }
    }
}

impl State {
    pub fn provider_label(index: usize) -> &'static str {
        match index {
            1 => "Kilo Gateway",
            2 => "Gemini",
            3 => "xAI",
            4 => "OpenCode local",
            5 => "ACP",
            6 => "Custom",
            _ => "OpenAI",
        }
    }

    pub fn provider_default_model(index: usize) -> &'static str {
        match index {
            1 => "anthropic/claude-sonnet-4.6",
            2 => "gemini-2.5-flash",
            3 => "grok-4",
            4 | 5 | 6 => "",
            _ => "gpt-4.1",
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

    pub fn market_submit_category_label(index: usize) -> &'static str {
        match index {
            1 => "Plugin",
            2 => "Skill",
            _ => "Agent",
        }
    }
}

pub fn init_state() -> State {
    let mut state = State::default();
    if let Ok(url) = std::env::var("BOTBOX_WORKER_URL") {
        if stream::parse_worker_url(&url).is_ok() {
            state.worker_url = url;
        }
    }
    if let Ok(url) = std::env::var("BOTBOX_PAIRING_URL") {
        if stream::parse_worker_url(&url).is_ok() {
            state.pairing_url = url;
        }
    }
    if let Ok(token) = std::env::var("BOTBOX_OPERATOR_TOKEN") {
        let trimmed = token.trim();
        if !trimmed.is_empty() {
            state.operator_token = TextEdit::new(trimmed);
        }
    }
    #[cfg(windows)]
    {
        state.pair_slot = Some(rune::NativeView::new());
        state.pairing_status = "Native view slot ready".into();
    }
    state
}

fn setup(state: &mut State, waker: rune::Waker) {
    stream::install_waker(state, waker.clone());
    live::install_waker(waker.clone());
    marketplace::install_waker(waker.clone());
    queue::install_waker(waker.clone());
    messages::install_waker(waker.clone());
    sessions::install_waker(waker.clone());
    teams::install_waker(waker.clone());
    files::install_waker(waker.clone());
    agents::install_waker(waker.clone());
    status::install_waker(waker.clone());
    settings::install_waker(waker);
    agents::refresh(state);
    queue::refresh(state);
    status::refresh(state);
    settings::refresh(state);
    stream::resume_session(state);
    sessions::refresh(state);
    live::sync(state);
}

fn poll(state: &mut State, now: f64, tx: &mut rune::Tx) -> bool {
    live::sync(state);
    let a = stream::poll(state, now, tx);
    let b = marketplace::poll(state);
    let c = queue::poll(state);
    let d = teams::poll(state);
    let e = pairing_browser::poll(state);
    let f = files::poll(state, tx);
    let g = agents::poll(state);
    let h = messages::poll(state);
    let i = status::poll(state);
    let j = settings::poll(state);
    let k = avatar::poll(state, now, tx);
    let l = live::poll(state);
    let m = sessions::poll(state);
    a || b || c || d || e || f || g || h || i || j || k || l || m
}

pub fn app_spec(size: (f32, f32)) -> AppSpec<State> {
    let mut spec = AppSpec::new(TITLE, size, init_state, view::view);
    spec.setup = Some(setup);
    spec.poll = Some(poll);
    spec
}

pub fn desktop_spec() -> AppSpec<State> {
    app_spec((1100.0, 720.0))
}

#[cfg(test)]
mod tests {
    use super::*;
    use rune::{Env, Runtime};

    #[test]
    fn shell_renders_toolbar_sidebar_stream_and_runner_badge() {
        let mut rt = Runtime::new(
            State::default(),
            view::view,
            (1100.0, 720.0),
            Env::new(true, 2.0),
        );
        rt.frame(0.0);
        assert!(rt.find("toolbar").is_some());
        assert!(rt.find("sidebar").is_some());
        assert!(rt.find("avatar-side-0").is_some());
        assert!(rt.find("avatar-hero").is_some());
        assert!(rt.find("stream").is_some());
        assert!(rt.find("runner-badge").is_some());
        assert!(rt.find("providers").is_some());
        assert!(rt.find("turn-model").is_some());
        assert!(rt.find("content").is_some());
    }

    #[test]
    fn queue_toggle_opens_drawer() {
        let mut state = State::default();
        // Invalid URL so refresh returns before spawning a network thread.
        state.worker_url = "http://example.com".into();
        let mut rt = Runtime::new(state, view::view, (1100.0, 720.0), Env::new(true, 2.0));
        rt.frame(0.0);
        let (x, y) = rt.find("queue-toggle").expect("queue-toggle");
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        rt.frame(1.0 / 60.0);
        assert!(rt.state.queue_open);
        assert!(rt.find("queue-drawer").is_some());
    }

    #[test]
    fn pending_queue_item_survives_screen_switch() {
        let mut state = State::default();
        state.worker_url = "http://example.com".into();
        state.queue_open = true;
        state.queue_items.push(QueueItem {
            task_id: "perm_ask".into(),
            agent_id: "agent_1".into(),
            status: "pending".into(),
            detail: "bash".into(),
        });
        let mut rt = Runtime::new(state, view::view, (1100.0, 720.0), Env::new(true, 2.0));
        rt.frame(0.0);
        assert!(rt.find("queue-approve").is_some());
        let (x, y) = rt.find("nav-files").expect("nav-files");
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        rt.frame(1.0 / 60.0);
        assert_eq!(rt.state.screen, 3);
        assert!(rt.find("queue-drawer").is_some());
        assert!(rt.find("queue-approve").is_some());
        assert_eq!(rt.state.queue_items[0].task_id, "perm_ask");
    }

    #[test]
    fn messages_toggle_opens_drawer() {
        let mut state = State::default();
        // Invalid URL so refresh returns before spawning a network thread.
        state.worker_url = "http://example.com".into();
        let mut rt = Runtime::new(state, view::view, (1100.0, 720.0), Env::new(true, 2.0));
        rt.frame(0.0);
        assert!(rt.find("messages-drawer").is_none());
        let (x, y) = rt.find("messages-toggle").expect("messages-toggle");
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        rt.frame(1.0 / 60.0);
        assert!(rt.state.messages_open);
        assert!(rt.find("messages-drawer").is_some());
        assert!(rt.find("messages-from").is_some());
        assert!(rt.find("messages-to").is_some());
        assert!(rt.find("messages-body").is_some());
        assert!(rt.find("messages-send").is_some());
    }

    #[test]
    fn sessions_toggle_opens_drawer() {
        let mut state = State::default();
        state.worker_url = "http://example.com".into();
        let mut rt = Runtime::new(state, view::view, (1100.0, 720.0), Env::new(true, 2.0));
        rt.frame(0.0);
        assert!(rt.find("sessions-drawer").is_none());
        let (x, y) = rt.find("sessions-toggle").expect("sessions-toggle");
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        rt.frame(1.0 / 60.0);
        assert!(rt.state.sessions_open);
        assert!(rt.find("sessions-drawer").is_some());
        assert!(rt.find("sessions-empty").is_some());
        assert!(rt.find("sessions-refresh").is_some());
    }

    #[test]
    fn new_chat_toolbar_clears_stream_and_mints_session() {
        let mut state = State::default();
        let previous = state.session_id.clone();
        state.stream = "You: hi\n".into();
        state.chat_history.push(ChatTurn {
            role: "user".into(),
            content: "hi".into(),
        });
        let mut rt = Runtime::new(state, view::view, (1100.0, 720.0), Env::new(true, 2.0));
        rt.frame(0.0);
        let (x, y) = rt.find("new-chat").expect("new-chat");
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        rt.frame(1.0 / 60.0);
        assert!(rt.state.stream.is_empty());
        assert!(rt.state.chat_history.is_empty());
        assert_ne!(rt.state.session_id, previous);
        assert!(rt.state.session_id.starts_with("ses_agent_1_"));
    }

    #[test]
    fn pending_queue_item_shows_approve_and_reject() {
        let mut rt = Runtime::new(
            State::default(),
            view::view,
            (1100.0, 720.0),
            Env::new(true, 2.0),
        );
        rt.state.queue_open = true;
        rt.state.queue_items.push(QueueItem {
            task_id: "perm_1".into(),
            agent_id: "agent_1".into(),
            status: "pending".into(),
            detail: "bash".into(),
        });
        rt.frame(0.0);
        assert!(rt.find("queue-approve").is_some());
        assert!(rt.find("queue-reject").is_some());
    }

    #[test]
    fn phone_width_stacks_instead_of_sidebar() {
        let mut rt = Runtime::new(
            State::default(),
            view::view,
            (390.0, 844.0),
            Env::new(true, 2.0),
        );
        rt.frame(0.0);
        assert!(rt.find("sidebar").is_none());
        assert!(rt.find("agent-strip").is_some());
        assert!(rt.find("avatar-side-0").is_some());
        assert!(rt.find("avatar-hero").is_some());
        assert!(rt.find("content").is_some());
        assert!(rt.find("toolbar").is_some());
    }

    #[test]
    fn agent_settings_pane_shows_add_save_and_remove() {
        let mut rt = Runtime::new(
            State::default(),
            view::view,
            (1100.0, 720.0),
            Env::new(true, 2.0),
        );
        rt.frame(0.0);
        let (x, y) = rt.find("nav-agent").expect("nav-agent");
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        rt.frame(1.0 / 60.0);
        assert_eq!(rt.state.screen, 4);
        assert!(rt.find("agent-settings").is_some());
        assert!(rt.find("agent-add").is_some());
        assert!(rt.find("agent-save").is_some());
        assert!(rt.find("agent-remove").is_some());
        assert!(rt.find("agent-label").is_some());
        assert!(rt.find("agent-workspace").is_some());
    }

    #[test]
    fn market_pane_shows_operator_token_field() {
        let mut rt = Runtime::new(
            State::default(),
            view::view,
            (1100.0, 720.0),
            Env::new(true, 2.0),
        );
        rt.frame(0.0);
        let (x, y) = rt.find("nav-market").expect("nav-market");
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        rt.frame(1.0 / 60.0);
        assert_eq!(rt.state.screen, 1);
        assert!(rt.find("market-operator-token").is_some());
    }

    #[test]
    fn caption_band_clears_window_controls() {
        let mut rt = Runtime::new(
            State::default(),
            view::view,
            (1100.0, 720.0),
            Env::new(true, 2.0),
        );
        let mut insets = rune::ChromeInsets::default();
        insets.leading = 72.0;
        insets.trailing = 138.0;
        insets.height = TITLEBAR_H;
        rt.set_chrome_insets(insets);
        rt.frame(0.0);
        let (band, _) = rt.presented("titlebar").expect("titlebar");
        assert!((band[3] - band[1] - TITLEBAR_H).abs() < 0.5);
        let (label, _) = rt.presented("titlebar-label").expect("titlebar-label");
        assert!(
            label[0] >= insets.leading + 12.0 - 0.5,
            "title sits clear of the leading controls"
        );
        let right = 1100.0 - insets.trailing - 12.0;
        assert!(
            label[2] <= right + 0.5,
            "title sits clear of the trailing controls"
        );
    }

    #[test]
    fn send_sample_appends_stream() {
        let mut rt = Runtime::new(
            State::default(),
            view::view,
            (1100.0, 720.0),
            Env::new(true, 2.0),
        );
        rt.frame(0.0);
        assert!(rt.find("prompt-input").is_some());
        rt.state.prompt = rune::TextEdit::new("hello from the prompt");
        let (x, y) = rt.find("send").expect("send");
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        rt.frame(1.0 / 60.0);
        assert!(!rt.state.stream.is_empty());
        assert_eq!(rt.state.prompt.text, "hello from the prompt");
    }

    #[test]
    fn send_with_empty_prompt_does_not_invent_text() {
        let mut rt = Runtime::new(
            State::default(),
            view::view,
            (1100.0, 720.0),
            Env::new(true, 2.0),
        );
        rt.frame(0.0);
        let (x, y) = rt.find("send").expect("send");
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        rt.frame(1.0 / 60.0);
        assert!(rt.state.prompt.text.is_empty());
        assert!(!rt.state.streaming);
        assert!(rt.state.status_line.contains("Type a message"));
    }

    #[test]
    fn market_nav_opens_marketplace_pane() {
        let mut rt = Runtime::new(
            State::default(),
            view::view,
            (1100.0, 720.0),
            Env::new(true, 2.0),
        );
        rt.frame(0.0);
        assert!(rt.find("market").is_none());
        let (x, y) = rt.find("nav-market").expect("nav-market");
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        rt.frame(1.0 / 60.0);
        assert_eq!(rt.state.screen, 1);
        assert!(rt.find("market").is_some());
        assert!(rt.find("market-refresh").is_some());
        assert!(rt.find("content").is_none());
    }

    #[test]
    fn market_plugin_card_targets_selected_agent() {
        let mut state = State::default();
        state.screen = 1;
        state.market_listings = vec![marketplace::MarketListing {
            id: "listing_plugin_cite".into(),
            slug: "cite-short".into(),
            title: "Cite short".into(),
            summary: "Short cites".into(),
            category: "plugins".into(),
        }];
        let mut rt = Runtime::new(state, view::view, (1100.0, 720.0), Env::new(true, 2.0));
        rt.frame(0.0);
        assert!(rt.find("market-card-0").is_some());
        assert!(rt.find("market-install-0").is_some());
    }

    #[test]
    fn market_skill_card_targets_selected_agent() {
        let mut state = State::default();
        state.screen = 1;
        state.market_listings = vec![marketplace::MarketListing {
            id: "listing_skill_notes".into(),
            slug: "workspace-notes".into(),
            title: "Workspace notes".into(),
            summary: "Keep notes".into(),
            category: "skills".into(),
        }];
        let mut rt = Runtime::new(state, view::view, (1100.0, 720.0), Env::new(true, 2.0));
        rt.frame(0.0);
        assert!(rt.find("market-card-0").is_some());
        assert!(rt.find("market-install-0").is_some());
    }

    #[test]
    fn market_shows_submit_form_and_pending_review() {
        let mut state = State::default();
        state.screen = 1;
        state.market_submissions = vec![marketplace::MarketSubmission {
            id: "sub_desk".into(),
            slug: "desk-notes".into(),
            title: "Desk notes".into(),
            summary: "Short desk".into(),
            category: "agents".into(),
            status: "pending".into(),
        }];
        let mut rt = Runtime::new(state, view::view, (1100.0, 720.0), Env::new(true, 2.0));
        rt.frame(0.0);
        assert!(rt.find("market-submit").is_some());
        assert!(rt.find("market-submit-btn").is_some());
        assert!(rt.find("market-pending-0").is_some());
        assert!(rt.find("market-approve-0").is_some());
        assert!(rt.find("market-reject-0").is_some());
    }

    #[test]
    fn toolbar_shows_team_strip() {
        let mut rt = Runtime::new(
            State::default(),
            view::view,
            (1100.0, 720.0),
            Env::new(true, 2.0),
        );
        rt.frame(0.0);
        assert!(rt.find("team-strip").is_some());
        assert!(rt.find("team-chip-0").is_some());
        assert!(rt.find("team-refresh").is_some());
        assert_eq!(rt.state.team_id, "global");
    }

    #[test]
    fn pair_nav_opens_pair_pane() {
        let mut rt = Runtime::new(
            State::default(),
            view::view,
            (1100.0, 720.0),
            Env::new(true, 2.0),
        );
        rt.frame(0.0);
        assert!(rt.find("pair").is_none());
        let (x, y) = rt.find("nav-pair").expect("nav-pair");
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        rt.frame(1.0 / 60.0);
        assert_eq!(rt.state.screen, 2);
        assert!(rt.find("pair").is_some());
        assert!(rt.find("pair-open").is_some());
        assert!(rt.find("content").is_none());
        assert!(rt.find("market").is_none());
    }

    #[test]
    fn settings_nav_opens_secrets_pane() {
        let mut state = State::default();
        // Invalid URL so refresh returns before spawning a network thread.
        state.worker_url = "http://example.com".into();
        let mut rt = Runtime::new(state, view::view, (1100.0, 720.0), Env::new(true, 2.0));
        rt.frame(0.0);
        assert!(rt.find("settings").is_none());
        let (x, y) = rt.find("nav-settings").expect("nav-settings");
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        rt.frame(1.0 / 60.0);
        assert_eq!(rt.state.screen, 5);
        assert!(rt.find("settings").is_some());
        assert!(rt.find("settings-secret-KILO_API_KEY").is_some());
        assert!(rt.find("settings-save-KILO_API_KEY").is_some());
        assert!(rt.find("content").is_none());
    }

    #[test]
    fn chat_shows_status_line_and_worker_badge() {
        let mut rt = Runtime::new(
            State::default(),
            view::view,
            (1100.0, 720.0),
            Env::new(true, 2.0),
        );
        rt.frame(0.0);
        assert!(rt.find("status-line").is_some());
        assert!(rt.find("worker-badge").is_some());
        assert!(rt.find("nav-settings").is_some());
        assert!(rt.find("avatar-hero").is_some());
        assert!(rt.find("avatar-side-0").is_some());
        assert!(rt.find("avatar-mood").is_some());
    }

    #[test]
    fn avatar_mood_follows_sleep_stream_and_approval() {
        let mut state = State::default();
        state.worker_url = "http://example.com".into();
        let mut rt = Runtime::new(state, view::view, (1100.0, 720.0), Env::new(true, 2.0));
        rt.frame(0.0);
        assert_eq!(
            crate::avatar::mood_for(&rt.state, 0),
            crate::avatar::Mood::Sleep
        );

        rt.state.worker_online = true;
        rt.state.runner_status = "connected".into();
        rt.frame(1.0 / 60.0);
        assert_eq!(
            crate::avatar::mood_for(&rt.state, 0),
            crate::avatar::Mood::Idle
        );

        rt.state.streaming = true;
        rt.frame(1.0 / 60.0);
        assert_eq!(
            crate::avatar::mood_for(&rt.state, 0),
            crate::avatar::Mood::Think
        );

        rt.state.turn_assistant = "Hello".into();
        rt.frame(1.0 / 60.0);
        assert_eq!(
            crate::avatar::mood_for(&rt.state, 0),
            crate::avatar::Mood::Speak
        );

        rt.state.queue_items.push(QueueItem {
            task_id: "perm_avatar".into(),
            agent_id: "agent_1".into(),
            status: "pending".into(),
            detail: "bash".into(),
        });
        rt.frame(1.0 / 60.0);
        assert_eq!(
            crate::avatar::mood_for(&rt.state, 0),
            crate::avatar::Mood::Attention
        );
        assert!(rt.find("avatar-hero").is_some());
        assert!(rt.find("avatar-mood").is_some());
    }

    #[test]
    fn files_nav_opens_files_pane() {
        let mut rt = Runtime::new(
            State::default(),
            view::view,
            (1100.0, 720.0),
            Env::new(true, 2.0),
        );
        rt.frame(0.0);
        assert!(rt.find("files").is_none());
        let (x, y) = rt.find("nav-files").expect("nav-files");
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        rt.frame(1.0 / 60.0);
        assert_eq!(rt.state.screen, 3);
        assert!(rt.find("files").is_some());
        assert!(rt.find("files-refresh").is_some());
        assert!(rt.find("files-up").is_some());
        assert!(rt.find("files-preview").is_some());
        assert!(rt.find("files-mkdir").is_some());
        assert!(rt.find("files-mkdir-create").is_some());
        assert!(rt.find("content").is_none());
        assert!(
            rt.state.files_status.contains("Listing") || rt.state.files_status.contains("error")
        );
    }

    #[test]
    fn pair_open_queues_system_browser_url() {
        let mut rt = Runtime::new(
            State::default(),
            view::view,
            (1100.0, 720.0),
            Env::new(true, 2.0),
        );
        rt.state.screen = 2;
        rt.state.pairing_url = "http://127.0.0.1:8788".into();
        rt.frame(0.0);
        let (x, y) = rt.find("pair-open").expect("pair-open");
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        rt.frame(1.0 / 60.0);
        assert_eq!(
            rt.take_url_requests(),
            vec!["http://127.0.0.1:8788".to_string()]
        );
        assert!(
            rt.state.pairing_status.contains("Opening")
                || rt.state.pairing_status.contains("Opened")
        );
    }
}

#[cfg(target_os = "android")]
pub fn start() {
    rune::App::new(app_spec((390.0, 844.0))).run();
}

#[cfg(target_os = "android")]
rune::android_main!(start);
