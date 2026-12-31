//! Hot-patchable Bot-Box shell. Prefer editing function bodies under `rune dev`.

use rune::{Cx, El, ScrollSpec, Spring, TextStyle, col, el, row, spacer, text};
use rune_kit::{Button, Kit, TextInput};

use crate::State;

pub const TITLEBAR_H: f32 = 28.0;
const TOOLBAR_H: f32 = 50.0;
const SIDEBAR_W: f32 = 200.0;
const COMPACT_W: f32 = 700.0;
const RADIUS: f32 = 6.0;
const SPRING: Spring = Spring::new(0.28, 0.0);

const FONT_UI: TextStyle = TextStyle::new(12.0, 440.0).lh(16.0);
const FONT_UI_SEMIBOLD: TextStyle = TextStyle::new(12.0, 600.0).lh(16.0);
const FONT_MD: TextStyle = TextStyle::new(14.0, 600.0).lh(19.0).tracking(-0.05);
const FONT_MONO: TextStyle = TextStyle::new(12.0, 450.0).lh(16.0);

fn titlebar_h() -> f32 {
    if cfg!(any(target_os = "macos", target_os = "windows")) {
        TITLEBAR_H
    } else {
        0.0
    }
}

fn agent_avatar(k: &Kit, s: &State, index: usize, size: f32, key: &str) -> El {
    let agent_id = s
        .agents
        .get(index)
        .map(|agent| agent.id.as_str())
        .unwrap_or("agent");
    let mood = crate::avatar::mood_for(s, index);
    let gesture = crate::avatar::active_gesture(s, agent_id);
    crate::avatar::avatar_el(k, agent_id, mood, gesture, s.avatar_now, size, key)
}

fn agent_nav_item(k: &Kit, s: &State, label: &str, key: &str, selected: bool, index: usize) -> El {
    let bg = if selected {
        k.c.layer_01
    } else {
        k.c.bg_base.alpha(0.0)
    };
    row()
        .key(key)
        .w_full()
        .h(32.0)
        .px(10.0)
        .gap(8.0)
        .center_y()
        .radius(RADIUS)
        .fill(bg)
        .motion(SPRING)
        .on_press(move |st: &mut State| {
            crate::stream::select_agent(st, index);
        })
        .child(agent_avatar(
            k,
            s,
            index,
            22.0,
            &format!("avatar-side-{index}"),
        ))
        .child(
            text(label)
                .font(if selected { FONT_UI_SEMIBOLD } else { FONT_UI })
                .color(if selected {
                    k.c.text_base
                } else {
                    k.c.text_muted
                }),
        )
}

fn screen_nav_item(k: &Kit, label: &str, key: &str, selected: bool, screen: usize) -> El {
    let bg = if selected {
        k.c.layer_01
    } else {
        k.c.bg_base.alpha(0.0)
    };
    row()
        .key(key)
        .w_full()
        .h(32.0)
        .px(10.0)
        .gap(8.0)
        .center_y()
        .radius(RADIUS)
        .fill(bg)
        .motion(SPRING)
        .on_press(move |s: &mut State| {
            s.screen = screen;
            crate::queue::refresh(s);
            if screen == 1 {
                crate::marketplace::refresh(s);
            }
            if screen == 3 {
                crate::files::refresh(s);
            }
            if screen == 4 {
                crate::agents::sync_form(s);
                crate::agents::refresh(s);
            }
            if screen == 5 {
                crate::settings::refresh(s);
            }
        })
        .child(el().size(8.0, 8.0).radius(4.0).fill(if selected {
            k.c.bg_accent
        } else {
            k.c.border_base
        }))
        .child(
            text(label)
                .font(if selected { FONT_UI_SEMIBOLD } else { FONT_UI })
                .color(if selected {
                    k.c.text_base
                } else {
                    k.c.text_muted
                }),
        )
}

fn market_listing_card(
    k: &Kit,
    listing: &crate::marketplace::MarketListing,
    index: usize,
    agent_label: &str,
) -> El {
    let listing_id = listing.id.clone();
    let kind = if listing.is_plugin() {
        "Plugin"
    } else if listing.is_skill() {
        "Skill"
    } else {
        "Agent"
    };
    let install_hint = if listing.needs_agent_target() {
        format!("→ {agent_label}")
    } else {
        listing.slug.clone()
    };
    col()
        .key(format!("market-card-{index}"))
        .w_full()
        .padding(12.0)
        .gap(8.0)
        .radius(RADIUS)
        .fill(k.c.bg_base)
        .border(1.0, k.c.border_muted)
        .child(
            row()
                .w_full()
                .gap(8.0)
                .center_y()
                .child(
                    text(listing.title.clone())
                        .font(FONT_UI_SEMIBOLD)
                        .color(k.c.text_base),
                )
                .child(spacer())
                .child(text(kind).font(FONT_UI).color(k.c.text_muted)),
        )
        .child(
            text(listing.summary.clone())
                .font(FONT_UI)
                .color(k.c.text_muted),
        )
        .child(
            row()
                .w_full()
                .gap(8.0)
                .center_y()
                .child(
                    Button::new("Install")
                        .on_press(move |s: &mut State| {
                            crate::marketplace::install(s, listing_id.clone());
                        })
                        .build(k)
                        .key(format!("market-install-{index}")),
                )
                .child(spacer())
                .child(text(install_hint).font(FONT_UI).color(k.c.text_muted)),
        )
}

fn compact_screen_chip(k: &Kit, label: &str, key: &str, selected: bool, screen: usize) -> El {
    row()
        .key(key)
        .h(28.0)
        .px(10.0)
        .center_y()
        .radius(RADIUS)
        .fill(if selected {
            k.c.bg_accent
        } else {
            k.c.layer_01
        })
        .border(1.0, k.c.border_muted)
        .motion(SPRING)
        .on_press(move |st: &mut State| {
            st.screen = screen;
            crate::queue::refresh(st);
            if screen == 1 {
                crate::marketplace::refresh(st);
            }
            if screen == 3 {
                crate::files::refresh(st);
            }
            if screen == 4 {
                crate::agents::sync_form(st);
                crate::agents::refresh(st);
            }
            if screen == 5 {
                crate::settings::refresh(st);
            }
        })
        .child(text(label).font(FONT_UI).color(if selected {
            k.c.text_inverse
        } else {
            k.c.text_base
        }))
}

fn secret_field(k: &Kit, s: &State, name: &'static str) -> El {
    let set = crate::settings::secret_is_set(s, name);
    let edit = crate::settings::secret_edit_ref(s, name);
    let save_name = name;
    col()
        .key(format!("settings-row-{name}"))
        .w_full()
        .gap(6.0)
        .padding(10.0)
        .radius(RADIUS)
        .fill(k.c.bg_base)
        .border(1.0, k.c.border_muted)
        .child(
            row()
                .w_full()
                .gap(8.0)
                .center_y()
                .child(text(name).font(FONT_UI_SEMIBOLD).color(k.c.text_base))
                .child(spacer())
                .child(
                    text(if set { "set" } else { "missing" })
                        .font(FONT_UI)
                        .color(if set {
                            k.c.success.icon
                        } else {
                            k.c.text_muted
                        })
                        .key(format!("settings-status-{name}")),
                ),
        )
        .child(
            TextInput::new(edit)
                .placeholder(if set {
                    "Leave blank to keep the current key"
                } else {
                    "Paste the key — it is never shown again"
                })
                .label(name)
                .secure()
                .width(None)
                .height(36.0)
                .on_edit(move |st: &mut State| crate::settings::secret_edit(st, name))
                .build(k)
                .key(format!("settings-secret-{name}")),
        )
        .child(
            Button::new("Save")
                .on_press(move |st: &mut State| crate::settings::save(st, save_name))
                .build(k)
                .key(format!("settings-save-{name}")),
        )
}

fn provider_chip(k: &Kit, label: &str, key: &str, selected: bool, index: usize) -> El {
    row()
        .key(key)
        .h(28.0)
        .px(10.0)
        .center_y()
        .radius(RADIUS)
        .fill(if selected {
            k.c.bg_accent
        } else {
            k.c.layer_01
        })
        .border(1.0, k.c.border_muted)
        .motion(SPRING)
        .on_press(move |s: &mut State| s.provider = index)
        .child(text(label).font(FONT_UI).color(if selected {
            k.c.text_inverse
        } else {
            k.c.text_base
        }))
}

pub fn view(s: &State, cx: &mut Cx<State>) -> El {
    let dark = cx.system_dark();
    let k = rune_theme_opencode::kit(dark);
    let [top, right, bottom, left] = cx.safe_area();
    let bottom_pad = bottom.max(cx.keyboard_inset());
    let compact = cx.window_width() < COMPACT_W;
    let chrome = cx.chrome_insets();
    let band = if chrome.height > 0.0 {
        chrome.height
    } else {
        titlebar_h()
    };
    if band > 0.0 {
        cx.titlebar_height(band);
        cx.caption_color(k.c.text_base);
    }

    let title_strip = if band > 0.0 {
        row()
            .key("titlebar")
            .w_full()
            .h(band)
            .pl(chrome.leading + 12.0)
            .pr(chrome.trailing + 12.0)
            .gap(8.0)
            .center_y()
            .window_drag()
            .fill(k.c.bg_deep)
            .child(
                text(crate::TITLE)
                    .key("titlebar-label")
                    .font(FONT_MD)
                    .color(k.c.text_base),
            )
    } else {
        el().key("titlebar").w_full().h(0.0)
    };
    let caption = band > 0.0;

    let runner_label = if compact {
        match s.runner_status.as_str() {
            "connected" => "Live",
            "connecting" => "Connecting",
            "error" => "Error",
            _ => "Offline",
        }
    } else {
        match s.runner_status.as_str() {
            "connected" => "Runner · connected",
            "connecting" => "Runner · connecting",
            "error" => "Runner · error",
            _ => "Runner · offline",
        }
    };

    let worker_label = if s.worker_online {
        if compact {
            "Worker"
        } else {
            "Worker · online"
        }
    } else if compact {
        "Worker off"
    } else {
        "Worker · offline"
    };
    let worker_badge = row()
        .key("worker-badge")
        .h(28.0)
        .px(10.0)
        .gap(6.0)
        .center_y()
        .radius(RADIUS)
        .fill(k.c.layer_01)
        .border(1.0, k.c.border_muted)
        .child(el().size(8.0, 8.0).radius(4.0).fill(if s.worker_online {
            k.c.success.icon
        } else {
            k.c.border_base
        }))
        .child(text(worker_label).font(FONT_UI).color(k.c.text_muted));

    let runner_badge = row()
        .key("runner-badge")
        .h(28.0)
        .px(10.0)
        .gap(6.0)
        .center_y()
        .radius(RADIUS)
        .fill(k.c.layer_01)
        .border(1.0, k.c.border_muted)
        .child(
            el().size(8.0, 8.0)
                .radius(4.0)
                .fill(if s.runner_status == "connected" {
                    k.c.success.icon
                } else {
                    k.c.border_base
                }),
        )
        .child(text(runner_label).font(FONT_UI).color(k.c.text_muted));

    let mut team_strip = row().key("team-strip").gap(8.0).center_y();
    for (index, team) in s.teams.iter().enumerate() {
        let selected = s.team_id == team.id;
        let team_id = team.id.clone();
        team_strip = team_strip.child(
            row()
                .key(format!("team-chip-{index}"))
                .h(28.0)
                .px(10.0)
                .center_y()
                .radius(RADIUS)
                .fill(if selected {
                    k.c.bg_accent
                } else {
                    k.c.layer_01
                })
                .border(1.0, k.c.border_muted)
                .on_press(move |st: &mut State| crate::queue::select_team(st, team_id.clone()))
                .child(text(team.label.clone()).font(FONT_UI).color(if selected {
                    k.c.text_inverse
                } else {
                    k.c.text_base
                })),
        );
    }
    team_strip = team_strip.child(
        Button::new(if compact { "Teams" } else { "Refresh teams" })
            .on_press(|st: &mut State| crate::teams::refresh(st))
            .build(&k)
            .key("team-refresh"),
    );

    let queue_toggle = Button::new(if compact {
        if s.queue_open { "Hide" } else { "Queue" }
    } else if s.queue_open {
        "Hide queue"
    } else {
        "Show queue"
    })
    .on_press(|s: &mut State| {
        s.queue_open = !s.queue_open;
        if s.queue_open {
            crate::queue::refresh(s);
        }
    })
    .build(&k)
    .key("queue-toggle");

    let messages_toggle = Button::new(if compact {
        if s.messages_open { "Hide" } else { "Msgs" }
    } else if s.messages_open {
        "Hide messages"
    } else {
        "Messages"
    })
    .on_press(|s: &mut State| {
        s.messages_open = !s.messages_open;
        if s.messages_open {
            crate::messages::seed_form(s);
            crate::messages::refresh(s);
        }
    })
    .build(&k)
    .key("messages-toggle");

    let new_chat = Button::new(if compact { "New" } else { "New chat" })
        .on_press(|s: &mut State| crate::stream::new_chat(s))
        .build(&k)
        .key("new-chat");

    let sessions_toggle = Button::new(if compact {
        if s.sessions_open { "Hide" } else { "Sess" }
    } else if s.sessions_open {
        "Hide sessions"
    } else {
        "Sessions"
    })
    .on_press(|s: &mut State| {
        s.sessions_open = !s.sessions_open;
        if s.sessions_open {
            crate::sessions::refresh(s);
        }
    })
    .build(&k)
    .key("sessions-toggle");

    let send = row()
        .key("send")
        .h(28.0)
        .px(12.0)
        .center_y()
        .radius(RADIUS)
        .fill(k.c.bg_accent)
        .motion(SPRING)
        .on_press(|s: &mut State| crate::stream::begin_turn(s))
        .child(
            text(if s.streaming { "Sending" } else { "Send" })
                .font(FONT_UI_SEMIBOLD)
                .color(k.c.text_inverse),
        );

    let toolbar = if compact {
        col()
            .key("toolbar")
            .w_full()
            .px(12.0)
            .py(8.0)
            .gap(8.0)
            .fill(k.c.bg_deep)
            .child(
                row()
                    .w_full()
                    .h(28.0)
                    .gap(8.0)
                    .center_y()
                    .children(
                        (!caption).then(|| text(crate::TITLE).font(FONT_MD).color(k.c.text_base)),
                    )
                    .child(spacer())
                    .child(worker_badge)
                    .child(runner_badge)
                    .child(send),
            )
            .child(team_strip)
            .child(
                row()
                    .w_full()
                    .gap(8.0)
                    .child(new_chat)
                    .child(sessions_toggle)
                    .child(queue_toggle)
                    .child(messages_toggle)
                    .child(spacer()),
            )
    } else {
        row()
            .key("toolbar")
            .w_full()
            .h(TOOLBAR_H)
            .px(12.0)
            .gap(8.0)
            .center_y()
            .fill(k.c.bg_deep)
            .children((!caption).then(|| text(crate::TITLE).font(FONT_MD).color(k.c.text_base)))
            .child(spacer())
            .child(team_strip)
            .child(worker_badge)
            .child(runner_badge)
            .child(new_chat)
            .child(sessions_toggle)
            .child(queue_toggle)
            .child(messages_toggle)
            .child(send)
    };

    let hairline = el().w_full().h(1.0).fill(k.c.border_muted);

    let provider_name = State::provider_label(s.provider);
    let model_label = crate::stream::resolved_model(s);
    let agent_label = s
        .agents
        .get(s.agent_index)
        .map(|agent| agent.label.as_str())
        .unwrap_or("Agent");
    let chat_header = if model_label.is_empty() {
        format!("Agent · {agent_label} · Provider · {provider_name}")
    } else {
        format!("Agent · {agent_label} · Provider · {provider_name} · {model_label}")
    };
    let selected_mood = crate::avatar::mood_for(s, s.agent_index);
    let mood_copy = selected_mood.label(s.avatar_tool.as_deref());
    let header_row = row()
        .key("chat-hero")
        .w_full()
        .gap(10.0)
        .center_y()
        .child(agent_avatar(&k, s, s.agent_index, 56.0, "avatar-hero"))
        .child(
            col()
                .gap(2.0)
                .child(
                    text(chat_header)
                        .font(FONT_UI_SEMIBOLD)
                        .color(k.c.text_base),
                )
                .child(
                    text(mood_copy)
                        .key("avatar-mood")
                        .font(FONT_UI)
                        .color(k.c.text_muted),
                ),
        );
    let missing_key = crate::settings::provider_secret_name(s).and_then(|name| {
        if s.secret_status.is_empty() {
            None
        } else if crate::settings::secret_is_set(s, name) {
            None
        } else {
            Some(format!("{name} is missing — open Settings"))
        }
    });
    let status_copy = if !s.status_line.is_empty() {
        s.status_line.clone()
    } else if let Some(message) = missing_key {
        message
    } else if s.worker_online {
        format!(
            "Worker online · Runner {} · {provider_name}",
            if s.runner_status == "connected" {
                "connected"
            } else {
                "offline"
            }
        )
    } else {
        format!("Worker offline at {}", s.worker_url)
    };
    let stream_body = if s.stream.is_empty() {
        "Stream idle — send a prompt once the worker is up.".to_string()
    } else {
        s.stream.clone()
    };

    let model_placeholder = {
        let default_model = State::provider_default_model(s.provider);
        if default_model.is_empty() {
            "model id"
        } else {
            default_model
        }
    };
    let model_field = TextInput::new(&s.turn_model)
        .placeholder(model_placeholder)
        .label("Model")
        .width(None)
        .height(36.0)
        .on_edit(|s: &mut State| &mut s.turn_model)
        .build(&k)
        .key("turn-model");

    let providers_row = row()
        .key("providers")
        .w_full()
        .gap(8.0)
        .flex_wrap()
        .center_y()
        .child(provider_chip(&k, "OpenAI", "prov-0", s.provider == 0, 0))
        .child(provider_chip(&k, "Kilo", "prov-1", s.provider == 1, 1))
        .child(provider_chip(&k, "Gemini", "prov-2", s.provider == 2, 2))
        .child(provider_chip(&k, "xAI", "prov-3", s.provider == 3, 3))
        .child(provider_chip(&k, "OpenCode", "prov-4", s.provider == 4, 4))
        .child(provider_chip(&k, "ACP", "prov-5", s.provider == 5, 5))
        .child(provider_chip(&k, "Custom", "prov-6", s.provider == 6, 6))
        .child(
            el().w(if compact { 120.0 } else { 180.0 })
                .child(model_field),
        );

    let custom_fields = (s.provider == 6).then(|| {
        col()
            .key("custom-fields")
            .w_full()
            .gap(8.0)
            .child(
                TextInput::new(&s.custom_base_url)
                    .placeholder("https://api.example.com/v1")
                    .label("Base URL")
                    .width(None)
                    .height(36.0)
                    .on_edit(|s: &mut State| &mut s.custom_base_url)
                    .build(&k)
                    .key("custom-base-url"),
            )
            .child(
                TextInput::new(&s.custom_model)
                    .placeholder("model-id")
                    .label("Model")
                    .width(None)
                    .height(36.0)
                    .on_edit(|s: &mut State| &mut s.custom_model)
                    .build(&k)
                    .key("custom-model"),
            )
            .child(
                TextInput::new(&s.custom_secret_name)
                    .placeholder("CUSTOM_API_KEY")
                    .label("Secret name")
                    .width(None)
                    .height(36.0)
                    .on_edit(|s: &mut State| &mut s.custom_secret_name)
                    .build(&k)
                    .key("custom-secret-name"),
            )
    });

    let chat_pane = col()
        .key("content")
        .w_full()
        .h_full()
        .min_h(0.0)
        .padding(if compact { 12.0 } else { 16.0 })
        .gap(10.0)
        .fill(k.c.layer_01)
        .child(header_row)
        .child(providers_row)
        .children(custom_fields)
        .child(
            col()
                .key("stream")
                .w_full()
                .grow(1.0)
                .min_h(0.0)
                .padding(12.0)
                .gap(8.0)
                .radius(RADIUS)
                .fill(k.c.bg_base)
                .border(1.0, k.c.border_muted)
                .scroll(ScrollSpec::stick_bottom())
                .child(text(stream_body).font(FONT_MONO).color(k.c.text_base)),
        )
        .child(text(status_copy).key("status-line").font(FONT_UI).color(
            if s.status_line.is_empty() {
                k.c.text_muted
            } else {
                k.c.text_base
            },
        ))
        .child(
            TextInput::new(&s.prompt)
                .placeholder(if compact { "Message" } else { "Prompt" })
                .label("Prompt")
                .width(None)
                .height(40.0)
                .on_edit(|s: &mut State| &mut s.prompt)
                .on_submit(|s: &mut State, _| crate::stream::begin_turn(s))
                .build(&k)
                .key("prompt-input"),
        );

    let market_cards = if s.market_listings.is_empty() {
        col()
            .key("market-empty")
            .w_full()
            .grow(1.0)
            .padding(12.0)
            .radius(RADIUS)
            .fill(k.c.bg_base)
            .border(1.0, k.c.border_muted)
            .child(
                text("No listings loaded yet. Refresh when the worker is up.")
                    .font(FONT_UI)
                    .color(k.c.text_muted),
            )
    } else {
        let agent_label = s
            .agents
            .get(s.agent_index)
            .map(|agent| agent.label.as_str())
            .unwrap_or("agent");
        let mut cards = col()
            .key("market-cards")
            .w_full()
            .gap(8.0)
            .grow(1.0)
            .min_h(0.0);
        for (index, listing) in s.market_listings.iter().enumerate() {
            cards = cards.child(market_listing_card(&k, listing, index, agent_label));
        }
        cards
    };

    let body_hint = match s.market_submit_category {
        1 => "Plugin index.ts body",
        2 => "Skill body (SKILL.md frontmatter added if missing)",
        _ => "Agent instructions",
    };
    let mut submit_cats = row().key("market-submit-cats").w_full().gap(8.0).center_y();
    for (index, label) in ["Agent", "Plugin", "Skill"].iter().enumerate() {
        let selected = s.market_submit_category == index;
        submit_cats = submit_cats.child(
            row()
                .key(format!("market-submit-cat-{index}"))
                .h(28.0)
                .px(10.0)
                .center_y()
                .radius(RADIUS)
                .fill(if selected {
                    k.c.bg_accent
                } else {
                    k.c.layer_01
                })
                .border(1.0, k.c.border_muted)
                .on_press(move |st: &mut State| st.market_submit_category = index)
                .child(text(*label).font(FONT_UI).color(if selected {
                    k.c.text_inverse
                } else {
                    k.c.text_base
                })),
        );
    }

    let submit_form = col()
        .key("market-submit")
        .w_full()
        .padding(12.0)
        .gap(8.0)
        .radius(RADIUS)
        .fill(k.c.bg_base)
        .border(1.0, k.c.border_muted)
        .child(
            text("Submit for review")
                .font(FONT_UI_SEMIBOLD)
                .color(k.c.text_base),
        )
        .child(
            TextInput::new(&s.operator_token)
                .placeholder("BOTBOX_OPERATOR_TOKEN")
                .label("Operator token")
                .width(None)
                .height(36.0)
                .on_edit(|st: &mut State| &mut st.operator_token)
                .build(&k)
                .key("market-operator-token"),
        )
        .child(submit_cats)
        .child(
            TextInput::new(&s.market_submit_title)
                .placeholder("Title")
                .label("Title")
                .width(None)
                .height(36.0)
                .on_edit(|st: &mut State| &mut st.market_submit_title)
                .build(&k)
                .key("market-submit-title"),
        )
        .child(
            TextInput::new(&s.market_submit_summary)
                .placeholder("Summary")
                .label("Summary")
                .width(None)
                .height(36.0)
                .on_edit(|st: &mut State| &mut st.market_submit_summary)
                .build(&k)
                .key("market-submit-summary"),
        )
        .child(
            TextInput::new(&s.market_submit_body)
                .placeholder(body_hint)
                .label("Body")
                .width(None)
                .height(72.0)
                .on_edit(|st: &mut State| &mut st.market_submit_body)
                .build(&k)
                .key("market-submit-body"),
        )
        .child(
            Button::new("Submit")
                .on_press(|st: &mut State| crate::marketplace::submit(st))
                .build(&k)
                .key("market-submit-btn"),
        );

    let pending: Vec<_> = s
        .market_submissions
        .iter()
        .filter(|row| row.is_pending())
        .cloned()
        .collect();
    let review_queue = if pending.is_empty() {
        col()
            .key("market-review-empty")
            .w_full()
            .padding(12.0)
            .gap(4.0)
            .radius(RADIUS)
            .fill(k.c.bg_base)
            .border(1.0, k.c.border_muted)
            .child(
                text("Review queue")
                    .font(FONT_UI_SEMIBOLD)
                    .color(k.c.text_base),
            )
            .child(
                text("No pending submissions.")
                    .font(FONT_UI)
                    .color(k.c.text_muted),
            )
    } else {
        let mut cards = col().key("market-review").w_full().gap(8.0).child(
            text("Review queue")
                .font(FONT_UI_SEMIBOLD)
                .color(k.c.text_base),
        );
        for (index, submission) in pending.iter().enumerate() {
            let approve_id = submission.id.clone();
            let reject_id = submission.id.clone();
            cards = cards.child(
                col()
                    .key(format!("market-pending-{index}"))
                    .w_full()
                    .padding(12.0)
                    .gap(8.0)
                    .radius(RADIUS)
                    .fill(k.c.bg_base)
                    .border(1.0, k.c.border_muted)
                    .child(
                        row()
                            .w_full()
                            .gap(8.0)
                            .center_y()
                            .child(
                                text(submission.title.clone())
                                    .font(FONT_UI_SEMIBOLD)
                                    .color(k.c.text_base),
                            )
                            .child(spacer())
                            .child(
                                text(submission.kind_label())
                                    .font(FONT_UI)
                                    .color(k.c.text_muted),
                            ),
                    )
                    .child(
                        text(submission.summary.clone())
                            .font(FONT_UI)
                            .color(k.c.text_muted),
                    )
                    .child(
                        row()
                            .w_full()
                            .gap(8.0)
                            .center_y()
                            .child(
                                Button::new("Approve")
                                    .on_press(move |st: &mut State| {
                                        crate::marketplace::approve_submission(
                                            st,
                                            approve_id.clone(),
                                        );
                                    })
                                    .build(&k)
                                    .key(format!("market-approve-{index}")),
                            )
                            .child(
                                Button::new("Reject")
                                    .on_press(move |st: &mut State| {
                                        crate::marketplace::reject_submission(
                                            st,
                                            reject_id.clone(),
                                        );
                                    })
                                    .build(&k)
                                    .key(format!("market-reject-{index}")),
                            )
                            .child(spacer())
                            .child(
                                text(submission.slug.clone())
                                    .font(FONT_UI)
                                    .color(k.c.text_muted),
                            ),
                    ),
            );
        }
        cards
    };

    let mut agent_profile_strip = row()
        .key("agent-profile-strip")
        .w_full()
        .gap(8.0)
        .flex_wrap()
        .center_y();
    for (index, profile) in s.agent_profiles.iter().enumerate() {
        let selected = s.agent_edit_profile_id == profile.id;
        let profile_id = profile.id.clone();
        agent_profile_strip = agent_profile_strip.child(
            row()
                .key(format!("agent-profile-{index}"))
                .h(28.0)
                .px(10.0)
                .center_y()
                .radius(RADIUS)
                .fill(if selected {
                    k.c.bg_accent
                } else {
                    k.c.layer_01
                })
                .border(1.0, k.c.border_muted)
                .on_press(move |st: &mut State| st.agent_edit_profile_id = profile_id.clone())
                .child(
                    text(profile.label.clone())
                        .font(FONT_UI)
                        .color(if selected {
                            k.c.text_inverse
                        } else {
                            k.c.text_base
                        }),
                ),
        );
    }

    let can_remove = s.agents.len() > 1;
    let agent_pane = col()
        .key("agent-settings")
        .w_full()
        .h_full()
        .padding(16.0)
        .gap(12.0)
        .fill(k.c.layer_01)
        .child(text("Agent").font(FONT_MD).color(k.c.text_base))
        .child(
            text("Add, rename, or remove an agent without installing a marketplace listing.")
                .font(FONT_UI)
                .color(k.c.text_muted),
        )
        .child(
            row()
                .w_full()
                .gap(8.0)
                .center_y()
                .child(
                    Button::new("Refresh")
                        .on_press(|s: &mut State| crate::agents::refresh(s))
                        .build(&k)
                        .key("agent-refresh"),
                )
                .child(spacer())
                .child(
                    text(s.agent_status.clone())
                        .font(FONT_UI)
                        .color(k.c.text_muted),
                ),
        )
        .child(
            col()
                .key("agent-edit-fields")
                .w_full()
                .gap(8.0)
                .child(text("Label").font(FONT_UI_SEMIBOLD).color(k.c.text_muted))
                .child(
                    TextInput::new(&s.agent_edit_label)
                        .placeholder("Primary")
                        .build(&k)
                        .key("agent-label")
                        .w_full()
                        .h(36.0)
                        .on_edit(|s: &mut State| &mut s.agent_edit_label),
                )
                .child(
                    text("Workspace path")
                        .font(FONT_UI_SEMIBOLD)
                        .color(k.c.text_muted),
                )
                .child(
                    TextInput::new(&s.agent_edit_workspace)
                        .placeholder("~/BotBox/Agents/agent_1")
                        .build(&k)
                        .key("agent-workspace")
                        .w_full()
                        .h(36.0)
                        .on_edit(|s: &mut State| &mut s.agent_edit_workspace),
                )
                .child(
                    text("Provider profile")
                        .font(FONT_UI_SEMIBOLD)
                        .color(k.c.text_muted),
                )
                .child(agent_profile_strip),
        )
        .child(
            row()
                .key("agent-actions")
                .w_full()
                .gap(8.0)
                .center_y()
                .child(
                    Button::new("Add")
                        .on_press(|s: &mut State| crate::agents::create(s))
                        .build(&k)
                        .key("agent-add"),
                )
                .child(
                    Button::new("Save")
                        .on_press(|s: &mut State| crate::agents::save(s))
                        .build(&k)
                        .key("agent-save"),
                )
                .children(can_remove.then(|| {
                    Button::new("Remove")
                        .on_press(|s: &mut State| crate::agents::remove(s))
                        .build(&k)
                        .key("agent-remove")
                })),
        );

    let market_pane = col()
        .key("market")
        .w_full()
        .h_full()
        .padding(16.0)
        .gap(12.0)
        .fill(k.c.layer_01)
        .child(text("Marketplace").font(FONT_MD).color(k.c.text_base))
        .child(
            text(
                "Install listings, submit new agents/plugins/skills for review, and approve the pending queue.",
            )
            .font(FONT_UI)
            .color(k.c.text_muted),
        )
        .child(
            row()
                .w_full()
                .gap(8.0)
                .center_y()
                .child(
                    Button::new("Refresh")
                        .on_press(|s: &mut State| crate::marketplace::refresh(s))
                        .build(&k)
                        .key("market-refresh"),
                )
                .child(spacer())
                .child(
                    text(s.market_status.clone())
                        .font(FONT_UI)
                        .color(k.c.text_muted),
                ),
        )
        .child(submit_form)
        .child(review_queue)
        .child(market_cards);

    let files_pane = {
        let agent_label = s
            .agents
            .get(s.agent_index)
            .map(|agent| agent.label.clone())
            .unwrap_or_else(|| "agent".into());
        let location = if s.files_prefix.is_empty() {
            format!("{agent_label}/")
        } else {
            format!("{agent_label}/{}/", s.files_prefix)
        };
        let mut rows = col().key("files-list").w_full().gap(6.0).min_h(0.0);
        if s.files_entries.is_empty() {
            rows = rows.child(
                text("No files in this folder (or runner offline).")
                    .font(FONT_UI)
                    .color(k.c.text_muted),
            );
        } else {
            for (index, entry) in s.files_entries.iter().enumerate() {
                let name = entry.name.clone();
                let save_name = entry.name.clone();
                let delete_name = entry.name.clone();
                let is_dir = entry.is_dir();
                let label = entry.line();
                let action = if is_dir { "Open" } else { "Pull" };
                let mut file_row = row()
                    .key(format!("file-row-{index}"))
                    .w_full()
                    .gap(8.0)
                    .center_y()
                    .padding(8.0)
                    .radius(RADIUS)
                    .fill(k.c.layer_01)
                    .border(1.0, k.c.border_muted)
                    .child(text(label).font(FONT_UI).color(k.c.text_base).grow(1.0))
                    .child(
                        Button::new(action)
                            .on_press(move |st: &mut State| {
                                if is_dir {
                                    crate::files::open_dir(st, name.clone());
                                } else {
                                    crate::files::pull(st, name.clone());
                                }
                            })
                            .build(&k)
                            .key(format!("file-open-{index}")),
                    );
                if !is_dir {
                    file_row = file_row.child(
                        Button::new("Save")
                            .on_press(move |st: &mut State| {
                                crate::files::save(st, save_name.clone());
                            })
                            .build(&k)
                            .key(format!("file-save-{index}")),
                    );
                }
                file_row = file_row.child(
                    Button::new("Delete")
                        .on_press(move |st: &mut State| {
                            crate::files::remove(st, delete_name.clone());
                        })
                        .build(&k)
                        .key(format!("file-delete-{index}")),
                );
                rows = rows.child(file_row);
            }
        }
        let preview_title = if s.files_preview_name.is_empty() {
            "Preview".into()
        } else {
            s.files_preview_name.clone()
        };
        let preview_body = if s.files_preview.is_empty() {
            "Pull a file to preview UTF-8 text (up to 64 KiB). Save writes bytes to the device."
                .into()
        } else {
            s.files_preview.clone()
        };
        let preview = col()
            .w_full()
            .gap(4.0)
            .child(
                text(preview_title)
                    .font(FONT_UI_SEMIBOLD)
                    .color(k.c.text_base),
            )
            .child(text(preview_body).font(FONT_UI).color(k.c.text_muted));
        col()
            .key("files")
            .grow(1.0)
            .min_w(0.0)
            .min_h(0.0)
            .padding(16.0)
            .gap(12.0)
            .child(text("Files").font(FONT_UI_SEMIBOLD).color(k.c.text_base))
            .child(
                text(
                    "Browse the selected agent workspace on the connected runner. Bytes stay local — no R2.",
                )
                .font(FONT_UI)
                .color(k.c.text_muted),
            )
            .child(
                row()
                    .w_full()
                    .gap(8.0)
                    .center_y()
                    .child(
                        Button::new("Refresh")
                            .on_press(|st: &mut State| crate::files::refresh(st))
                            .build(&k)
                            .key("files-refresh"),
                    )
                    .child(
                        Button::new("Up")
                            .on_press(|st: &mut State| crate::files::open_parent(st))
                            .build(&k)
                            .key("files-up"),
                    )
                    .child(spacer())
                    .child(text(location).font(FONT_UI).color(k.c.text_muted))
                    .child(
                        text(s.files_status.clone())
                            .font(FONT_UI)
                            .color(k.c.text_muted)
                            .key("files-status"),
                    ),
            )
            .child(rows)
            .child(
                col()
                    .key("files-mkdir")
                    .w_full()
                    .gap(8.0)
                    .padding(8.0)
                    .radius(RADIUS)
                    .fill(k.c.layer_01)
                    .border(1.0, k.c.border_muted)
                    .child(
                        text("New folder")
                            .font(FONT_UI_SEMIBOLD)
                            .color(k.c.text_base),
                    )
                    .child(
                        TextInput::new(&s.files_mkdir_name)
                            .placeholder("folder")
                            .label("Name")
                            .width(None)
                            .height(36.0)
                            .on_edit(|st: &mut State| &mut st.files_mkdir_name)
                            .build(&k)
                            .key("files-mkdir-name"),
                    )
                    .child(
                        Button::new("Create folder")
                            .on_press(|st: &mut State| crate::files::mkdir(st))
                            .build(&k)
                            .key("files-mkdir-create"),
                    ),
            )
            .child(
                col()
                    .key("files-upload")
                    .w_full()
                    .gap(8.0)
                    .padding(8.0)
                    .radius(RADIUS)
                    .fill(k.c.layer_01)
                    .border(1.0, k.c.border_muted)
                    .child(
                        text("Put text file (sync, ≤512 KiB)")
                            .font(FONT_UI_SEMIBOLD)
                            .color(k.c.text_base),
                    )
                    .child(
                        TextInput::new(&s.files_upload_name)
                            .placeholder("name.txt")
                            .label("Name")
                            .width(None)
                            .height(36.0)
                            .on_edit(|st: &mut State| &mut st.files_upload_name)
                            .build(&k)
                            .key("files-upload-name"),
                    )
                    .child(
                        TextInput::new(&s.files_upload_body)
                            .placeholder("File contents")
                            .label("Body")
                            .width(None)
                            .height(72.0)
                            .on_edit(|st: &mut State| &mut st.files_upload_body)
                            .build(&k)
                            .key("files-upload-body"),
                    )
                    .child(
                        Button::new("Put")
                            .on_press(|st: &mut State| crate::files::upload(st))
                            .build(&k)
                            .key("files-upload-put"),
                    ),
            )
            .child(
                col()
                    .key("files-preview")
                    .w_full()
                    .gap(4.0)
                    .padding(8.0)
                    .radius(RADIUS)
                    .fill(k.c.layer_01)
                    .border(1.0, k.c.border_muted)
                    .child(preview),
            )
    };

    let mut settings_fields = col().key("settings-fields").w_full().gap(8.0);
    for name in crate::settings::SECRET_NAMES {
        settings_fields = settings_fields.child(secret_field(&k, s, name));
    }
    let settings_pane = col()
        .key("settings")
        .w_full()
        .h_full()
        .min_h(0.0)
        .padding(16.0)
        .gap(12.0)
        .fill(k.c.layer_01)
        .scroll(ScrollSpec::default())
        .child(text("Settings").font(FONT_MD).color(k.c.text_base))
        .child(
            text("Cloud provider keys stay on the worker. Saved values are never shown.")
                .font(FONT_UI)
                .color(k.c.text_muted),
        )
        .child(
            row()
                .w_full()
                .gap(8.0)
                .center_y()
                .child(
                    Button::new("Refresh")
                        .on_press(|st: &mut State| crate::settings::refresh(st))
                        .build(&k)
                        .key("settings-refresh"),
                )
                .child(spacer())
                .child(
                    text(s.settings_status.clone())
                        .font(FONT_UI)
                        .color(k.c.text_muted)
                        .key("settings-status"),
                ),
        )
        .child(settings_fields);

    let main_pane = match s.screen {
        1 => market_pane,
        2 => crate::pairing_browser::pair_pane(&k, s),
        3 => files_pane,
        4 => agent_pane,
        5 => settings_pane,
        _ => chat_pane,
    };

    let queue_open = if s.queue_open {
        let pending = s.queue_items.iter().find(|item| item.is_pending()).cloned();
        let mut drawer = col()
            .key("queue-drawer")
            .padding(12.0)
            .gap(8.0)
            .fill(k.c.bg_base)
            .border(1.0, k.c.border_muted)
            .child(
                text("Task queue")
                    .font(FONT_UI_SEMIBOLD)
                    .color(k.c.text_base),
            )
            .child(
                text(if s.queue_items.is_empty() {
                    "No tasks".into()
                } else {
                    s.queue_items
                        .iter()
                        .map(|item| item.line())
                        .collect::<Vec<_>>()
                        .join("\n")
                })
                .font(FONT_UI)
                .color(k.c.text_muted),
            );
        if let Some(item) = pending {
            let task_id = item.task_id.clone();
            let reject_id = item.task_id.clone();
            drawer = drawer
                .child(
                    Button::new("Approve")
                        .on_press(move |s: &mut State| crate::queue::approve(s, task_id.clone()))
                        .build(&k)
                        .key("queue-approve"),
                )
                .child(
                    Button::new("Reject")
                        .on_press(move |s: &mut State| crate::queue::reject(s, reject_id.clone()))
                        .build(&k)
                        .key("queue-reject"),
                );
        }
        if compact {
            drawer.w_full().h(200.0)
        } else {
            drawer.w(220.0).h_full()
        }
    } else if compact {
        el().key("queue-drawer-closed").w_full().h(0.0)
    } else {
        el().key("queue-drawer-closed").w(0.0).h_full()
    };

    let messages_open = if s.messages_open {
        let list_body = if s.messages_items.is_empty() {
            "No messages".into()
        } else {
            s.messages_items
                .iter()
                .map(|item| item.line())
                .collect::<Vec<_>>()
                .join("\n")
        };
        let mut drawer = col()
            .key("messages-drawer")
            .w_full()
            .padding(12.0)
            .gap(8.0)
            .fill(k.c.bg_base)
            .border(1.0, k.c.border_muted)
            .child(
                text("Agent messages")
                    .font(FONT_UI_SEMIBOLD)
                    .color(k.c.text_base),
            )
            .child(text(list_body).font(FONT_UI).color(k.c.text_muted))
            .child(
                TextInput::new(&s.messages_from)
                    .placeholder("agent_1")
                    .label("From")
                    .width(None)
                    .height(36.0)
                    .on_edit(|st: &mut State| &mut st.messages_from)
                    .build(&k)
                    .key("messages-from"),
            )
            .child(
                TextInput::new(&s.messages_to)
                    .placeholder("agent_2")
                    .label("To")
                    .width(None)
                    .height(36.0)
                    .on_edit(|st: &mut State| &mut st.messages_to)
                    .build(&k)
                    .key("messages-to"),
            )
            .child(
                TextInput::new(&s.messages_body)
                    .placeholder("Message body")
                    .label("Body")
                    .width(None)
                    .height(72.0)
                    .on_edit(|st: &mut State| &mut st.messages_body)
                    .on_submit(|st: &mut State, _| crate::messages::send(st))
                    .build(&k)
                    .key("messages-body"),
            )
            .child(
                row()
                    .w_full()
                    .gap(8.0)
                    .center_y()
                    .child(
                        Button::new("Send")
                            .on_press(|st: &mut State| crate::messages::send(st))
                            .build(&k)
                            .key("messages-send"),
                    )
                    .child(
                        Button::new("Refresh")
                            .on_press(|st: &mut State| crate::messages::refresh(st))
                            .build(&k)
                            .key("messages-refresh"),
                    )
                    .child(spacer())
                    .child(
                        text(s.messages_status.clone())
                            .font(FONT_UI)
                            .color(k.c.text_muted)
                            .key("messages-status"),
                    ),
            );
        if compact {
            drawer = drawer.w_full().h(280.0);
        } else {
            drawer = drawer.w(300.0).h_full();
        }
        drawer
    } else if compact {
        el().key("messages-drawer-closed").w_full().h(0.0)
    } else {
        el().key("messages-drawer-closed").w(0.0).h_full()
    };

    let sessions_open = if s.sessions_open {
        let mut drawer = col()
            .key("sessions-drawer")
            .w_full()
            .padding(12.0)
            .gap(8.0)
            .fill(k.c.bg_base)
            .border(1.0, k.c.border_muted)
            .child(
                text("Saved sessions")
                    .font(FONT_UI_SEMIBOLD)
                    .color(k.c.text_base),
            )
            .child(
                text(s.sessions_status.clone())
                    .font(FONT_UI)
                    .color(k.c.text_muted)
                    .key("sessions-status"),
            );
        if s.sessions_items.is_empty() {
            drawer = drawer.child(
                text("No saved sessions yet. Send a message to persist a chat.")
                    .font(FONT_UI)
                    .color(k.c.text_muted)
                    .key("sessions-empty"),
            );
        } else {
            for (index, item) in s.sessions_items.iter().enumerate() {
                let open_id = item.session_id.clone();
                let delete_id = item.session_id.clone();
                let active = item.session_id == s.session_id;
                drawer = drawer.child(
                    row()
                        .w_full()
                        .gap(8.0)
                        .center_y()
                        .child(
                            Button::new(&item.line(active))
                                .on_press(move |st: &mut State| {
                                    crate::sessions::open(st, open_id.clone())
                                })
                                .build(&k)
                                .key(&format!("session-open-{index}")),
                        )
                        .child(
                            Button::new("Delete")
                                .on_press(move |st: &mut State| {
                                    crate::sessions::delete(st, delete_id.clone())
                                })
                                .build(&k)
                                .key(&format!("session-delete-{index}")),
                        ),
                );
            }
        }
        drawer = drawer.child(
            Button::new("Refresh")
                .on_press(|st: &mut State| crate::sessions::refresh(st))
                .build(&k)
                .key("sessions-refresh"),
        );
        if compact {
            drawer.w_full().h(240.0)
        } else {
            drawer.w(280.0).h_full()
        }
    } else if compact {
        el().key("sessions-drawer-closed").w_full().h(0.0)
    } else {
        el().key("sessions-drawer-closed").w(0.0).h_full()
    };

    let body = if compact {
        let mut agent_strip = row()
            .key("agent-strip")
            .w_full()
            .px(12.0)
            .py(8.0)
            .gap(8.0)
            .flex_wrap()
            .fill(k.c.bg_base);
        for (index, agent) in s.agents.iter().enumerate() {
            let selected = s.screen == 0 && s.agent_index == index;
            let label = agent.label.clone();
            agent_strip = agent_strip.child(
                row()
                    .key(format!("nav-agent-{index}"))
                    .h(28.0)
                    .px(8.0)
                    .gap(6.0)
                    .center_y()
                    .radius(RADIUS)
                    .fill(if selected {
                        k.c.bg_accent
                    } else {
                        k.c.layer_01
                    })
                    .border(1.0, k.c.border_muted)
                    .motion(SPRING)
                    .on_press(move |st: &mut State| {
                        crate::stream::select_agent(st, index);
                    })
                    .child(agent_avatar(
                        &k,
                        s,
                        index,
                        18.0,
                        &format!("avatar-side-{index}"),
                    ))
                    .child(text(label).font(FONT_UI).color(if selected {
                        k.c.text_inverse
                    } else {
                        k.c.text_base
                    })),
            );
        }
        let screen_nav = row()
            .key("screen-nav")
            .w_full()
            .px(12.0)
            .py(8.0)
            .gap(8.0)
            .flex_wrap()
            .fill(k.c.bg_base)
            .child(compact_screen_chip(
                &k,
                "Chat",
                "nav-chat",
                s.screen == 0,
                0,
            ))
            .child(compact_screen_chip(
                &k,
                "Files",
                "nav-files",
                s.screen == 3,
                3,
            ))
            .child(compact_screen_chip(
                &k,
                "Market",
                "nav-market",
                s.screen == 1,
                1,
            ))
            .child(compact_screen_chip(
                &k,
                "Pair",
                "nav-pair",
                s.screen == 2,
                2,
            ))
            .child(compact_screen_chip(
                &k,
                "Agent",
                "nav-agent",
                s.screen == 4,
                4,
            ))
            .child(compact_screen_chip(
                &k,
                "Settings",
                "nav-settings",
                s.screen == 5,
                5,
            ));
        col()
            .key("body")
            .w_full()
            .grow(1.0)
            .min_h(0.0)
            .child(agent_strip)
            .child(el().w_full().h(1.0).fill(k.c.border_muted))
            .child(queue_open)
            .child(messages_open)
            .child(sessions_open)
            .child(main_pane.min_h(0.0))
            .child(el().w_full().h(1.0).fill(k.c.border_muted))
            .child(screen_nav)
    } else {
        let mut sidebar = col()
            .key("sidebar")
            .w(SIDEBAR_W)
            .h_full()
            .padding(8.0)
            .gap(4.0)
            .fill(k.c.bg_base)
            .child(text("Agents").font(FONT_UI_SEMIBOLD).color(k.c.text_muted));
        for (index, agent) in s.agents.iter().enumerate() {
            sidebar = sidebar.child(agent_nav_item(
                &k,
                s,
                &agent.label,
                &format!("nav-agent-{index}"),
                s.screen == 0 && s.agent_index == index,
                index,
            ));
        }
        sidebar = sidebar
            .child(spacer().h(8.0))
            .child(text("Views").font(FONT_UI_SEMIBOLD).color(k.c.text_muted))
            .child(screen_nav_item(&k, "Chat", "nav-chat", s.screen == 0, 0))
            .child(screen_nav_item(
                &k,
                "Market",
                "nav-market",
                s.screen == 1,
                1,
            ))
            .child(screen_nav_item(&k, "Pair", "nav-pair", s.screen == 2, 2))
            .child(screen_nav_item(&k, "Files", "nav-files", s.screen == 3, 3))
            .child(screen_nav_item(&k, "Agent", "nav-agent", s.screen == 4, 4))
            .child(screen_nav_item(
                &k,
                "Settings",
                "nav-settings",
                s.screen == 5,
                5,
            ));
        row()
            .key("body")
            .w_full()
            .grow(1.0)
            .min_h(0.0)
            .child(sidebar)
            .child(el().w(1.0).h_full().fill(k.c.border_muted))
            .child(main_pane.min_w(0.0))
            .child(queue_open)
            .child(messages_open)
            .child(sessions_open)
    };

    let layer = Vec::new();
    let shell = col()
        .w_full()
        .h_full()
        .pt(top)
        .pr(right)
        .pb(bottom_pad)
        .pl(left)
        .fill(k.c.bg_base)
        .child(title_strip)
        .child(toolbar)
        .child(hairline)
        .child(body);

    rune_kit::root(shell, layer)
}
