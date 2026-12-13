//! Hot-patchable Bot-Box shell. Prefer editing function bodies under `rune dev`.

use rune::{Cx, El, Spring, TextStyle, col, el, row, spacer, text};
use rune_kit::{Button, Kit};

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

fn nav_item(k: &Kit, label: &str, key: &str, selected: bool, index: usize) -> El {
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
        .on_press(move |s: &mut State| s.nav = index)
        .child(
            el()
                .size(8.0, 8.0)
                .radius(4.0)
                .fill(if selected {
                    k.c.bg_accent
                } else {
                    k.c.border_base
                }),
        )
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

fn provider_chip(k: &Kit, label: &str, key: &str, selected: bool, index: usize) -> El {
    row()
        .key(key)
        .h(28.0)
        .px(10.0)
        .center_y()
        .radius(RADIUS)
        .fill(if selected { k.c.bg_accent } else { k.c.layer_01 })
        .border(1.0, k.c.border_muted)
        .motion(SPRING)
        .on_press(move |s: &mut State| s.provider = index)
        .child(
            text(label)
                .font(FONT_UI)
                .color(if selected {
                    k.c.text_inverse
                } else {
                    k.c.text_base
                }),
        )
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
            el()
                .size(8.0, 8.0)
                .radius(4.0)
                .fill(if s.runner_status == "connected" {
                    k.c.success.icon
                } else {
                    k.c.border_base
                }),
        )
        .child(text(runner_label).font(FONT_UI).color(k.c.text_muted));

    let queue_toggle = Button::new(if compact {
        if s.queue_open { "Hide" } else { "Queue" }
    } else if s.queue_open {
        "Hide queue"
    } else {
        "Show queue"
    })
    .on_press(|s: &mut State| s.queue_open = !s.queue_open)
    .build(&k)
    .key("queue-toggle");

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
                    .children((!caption).then(|| {
                        text(crate::TITLE).font(FONT_MD).color(k.c.text_base)
                    }))
                    .child(spacer())
                    .child(runner_badge),
            )
            .child(
                row()
                    .w_full()
                    .gap(8.0)
                    .child(queue_toggle)
                    .child(spacer())
                    .child(send),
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
        .children((!caption).then(|| {
            text(crate::TITLE).font(FONT_MD).color(k.c.text_base)
        }))
        .child(spacer())
        .child(runner_badge)
        .child(queue_toggle)
        .child(send)
    };

    let hairline = el().w_full().h(1.0).fill(k.c.border_muted);

    let provider_name = State::provider_label(s.provider);
    let stream_body = if s.stream.is_empty() {
        "Stream idle — send a prompt once the worker is up.".to_string()
    } else {
        s.stream.clone()
    };

    let providers_row = row()
        .key("providers")
        .w_full()
        .gap(8.0)
        .flex_wrap()
        .child(provider_chip(&k, "OpenAI", "prov-0", s.provider == 0, 0))
        .child(provider_chip(&k, "Kilo", "prov-1", s.provider == 1, 1))
        .child(provider_chip(&k, "Gemini", "prov-2", s.provider == 2, 2))
        .child(provider_chip(&k, "xAI", "prov-3", s.provider == 3, 3))
        .child(provider_chip(&k, "OpenCode", "prov-4", s.provider == 4, 4));

    let chat_pane = col()
        .key("content")
        .w_full()
        .h_full()
        .padding(16.0)
        .gap(12.0)
        .fill(k.c.layer_01)
        .child(
            text(format!("Provider · {provider_name}"))
                .font(FONT_UI_SEMIBOLD)
                .color(k.c.text_base),
        )
        .child(providers_row)
        .child(
            col()
                .key("stream")
                .w_full()
                .grow(1.0)
                .padding(12.0)
                .gap(8.0)
                .radius(RADIUS)
                .fill(k.c.bg_base)
                .border(1.0, k.c.border_muted)
                .child(text("Stream").font(FONT_UI_SEMIBOLD).color(k.c.text_muted))
                .child(text(stream_body).font(FONT_MONO).color(k.c.text_base)),
        )
        .child(
            row()
                .key("prompt-bar")
                .w_full()
                .h(40.0)
                .px(12.0)
                .gap(8.0)
                .center_y()
                .radius(RADIUS)
                .fill(k.c.bg_base)
                .border(1.0, k.c.border_muted)
                .child(
                    text(if !s.prompt.is_empty() {
                        s.prompt.as_str()
                    } else if compact {
                        "Message"
                    } else {
                        "Prompt"
                    })
                    .font(FONT_UI)
                    .color(k.c.text_muted),
                ),
        );

    let queue_open = if s.queue_open {
        let drawer = col()
            .key("queue-drawer")
            .padding(12.0)
            .gap(8.0)
            .fill(k.c.bg_base)
            .border(1.0, k.c.border_muted)
            .child(text("Task queue").font(FONT_UI_SEMIBOLD).color(k.c.text_base))
            .child(
                text(if s.queue_items.is_empty() {
                    "No tasks".into()
                } else {
                    s.queue_items.join("\n")
                })
                .font(FONT_UI)
                .color(k.c.text_muted),
            )
            .child(
                Button::new("Add pending task")
                    .on_press(|s: &mut State| {
                        let n = s.queue_items.len() + 1;
                        s.queue_items
                            .push(format!("task_{n} · pending · approval ask"));
                    })
                    .build(&k)
                    .key("queue-add"),
            );
        if compact {
            drawer.w_full().h(160.0)
        } else {
            drawer.w(220.0).h_full()
        }
    } else if compact {
        el().key("queue-drawer-closed").w_full().h(0.0)
    } else {
        el().key("queue-drawer-closed").w(0.0).h_full()
    };

    let body = if compact {
        let agent_strip = row()
            .key("agent-strip")
            .w_full()
            .px(12.0)
            .py(8.0)
            .gap(8.0)
            .flex_wrap()
            .fill(k.c.bg_base)
            .child(provider_chip(&k, "Primary", "nav-agent-0", s.nav == 0, 0))
            .child(provider_chip(&k, "Research", "nav-agent-1", s.nav == 1, 1));
        col()
            .key("body")
            .w_full()
            .grow(1.0)
            .min_h(0.0)
            .child(agent_strip)
            .child(el().w_full().h(1.0).fill(k.c.border_muted))
            .child(queue_open)
            .child(chat_pane.min_h(0.0))
    } else {
        let sidebar = col()
            .key("sidebar")
            .w(SIDEBAR_W)
            .h_full()
            .padding(8.0)
            .gap(4.0)
            .fill(k.c.bg_base)
            .child(text("Agents").font(FONT_UI_SEMIBOLD).color(k.c.text_muted))
            .child(nav_item(&k, "Primary", "nav-agent-0", s.nav == 0, 0))
            .child(nav_item(&k, "Research", "nav-agent-1", s.nav == 1, 1))
            .child(spacer().h(8.0))
            .child(text("Views").font(FONT_UI_SEMIBOLD).color(k.c.text_muted))
            .child(nav_item(&k, "Chat", "nav-chat", s.nav == 2, 2))
            .child(nav_item(&k, "Providers", "nav-providers", s.nav == 3, 3));
        row()
            .key("body")
            .w_full()
            .grow(1.0)
            .min_h(0.0)
            .child(sidebar)
            .child(el().w(1.0).h_full().fill(k.c.border_muted))
            .child(chat_pane.min_w(0.0))
            .child(queue_open)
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
