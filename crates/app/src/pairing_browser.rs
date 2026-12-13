//! Pair tab: embed apps/web pairing UI on Windows via NativeView + wry.
//! Other platforms (and Windows without a backed host) open the pairing URL
//! in the system browser via `Tx::open_url`.

use rune::{El, TextStyle, Tx, col, el, row, text};
use rune_kit::{Button, Kit};

use crate::State;

const FONT_UI: TextStyle = TextStyle::new(12.0, 440.0).lh(16.0);
const FONT_UI_SEMIBOLD: TextStyle = TextStyle::new(12.0, 600.0).lh(16.0);
const FONT_MONO: TextStyle = TextStyle::new(12.0, 450.0).lh(16.0);

#[cfg(windows)]
mod host {
    use std::cell::RefCell;

    use rune::NativeView;

    use crate::State;
    use crate::stream::parse_worker_url;

    struct Hosted {
        url: String,
        _view: wry::WebView,
    }

    thread_local! {
        static HOSTED: RefCell<Option<Hosted>> = const { RefCell::new(None) };
    }

    pub(super) fn ensure_slot(state: &mut State) {
        if state.pair_slot.is_none() {
            state.pair_slot = Some(NativeView::new());
            state.pairing_status = "Native view slot ready".into();
        }
    }

    pub(super) fn poll(state: &mut State) -> bool {
        if state.screen != 2 {
            return false;
        }
        ensure_slot(state);
        let Some(slot) = state.pair_slot.as_ref() else {
            return false;
        };
        if !NativeView::is_supported() {
            state.pairing_status =
                "Embedded pairing browser needs a backed NativeView host".into();
            return false;
        }
        if !slot.in_window() {
            state.pairing_status = "Waiting for window attachment…".into();
            return false;
        }

        let url = state.pairing_url.clone();
        let already = HOSTED.with(|cell| {
            cell.borrow()
                .as_ref()
                .is_some_and(|hosted| hosted.url == url)
        });
        if already {
            return false;
        }

        match build_webview(slot, &url) {
            Ok(view) => {
                HOSTED.with(|cell| {
                    *cell.borrow_mut() = Some(Hosted {
                        url: url.clone(),
                        _view: view,
                    });
                });
                state.pairing_status = format!("Loaded {url}");
                true
            }
            Err(err) => {
                state.pairing_status = format!("WebView failed: {err}");
                true
            }
        }
    }

    fn build_webview(slot: &NativeView, url: &str) -> Result<wry::WebView, String> {
        wry::WebViewBuilder::new()
            .with_url(url)
            .with_navigation_handler(|candidate| parse_worker_url(&candidate).is_ok())
            .build_as_child(slot)
            .map_err(|err| err.to_string())
    }
}

pub fn poll(state: &mut State) -> bool {
    #[cfg(windows)]
    {
        return host::poll(state);
    }
    #[cfg(not(windows))]
    {
        let _ = state;
        false
    }
}

/// Open the pairing UI in the system browser (macOS/Linux/Android, or Windows fallback).
pub fn open_in_browser(state: &mut State, tx: &mut Tx) {
    let url = state.pairing_url.clone();
    match tx.open_url_then(&url, |s: &mut State, result, _| {
        s.pairing_status = match result {
            Ok(()) => format!("Opened {} in the system browser", s.pairing_url),
            Err(err) => format!("Could not open browser: {err}"),
        };
    }) {
        Ok(()) => {
            state.pairing_status = format!("Opening {url}…");
        }
        Err(err) => {
            state.pairing_status = format!("Could not open browser: {err}");
        }
    }
}

pub fn pair_pane(k: &Kit, s: &State) -> El {
    let mut pane = col()
        .key("pair")
        .w_full()
        .grow(1.0)
        .min_h(0.0)
        .padding(12.0)
        .gap(8.0)
        .child(
            row()
                .w_full()
                .gap(8.0)
                .center_y()
                .child(text("Pair").font(FONT_UI_SEMIBOLD).color(k.c.text_base))
                .child(
                    Button::new("Open in browser")
                        .on_press(|s: &mut State, tx: &mut Tx| open_in_browser(s, tx))
                        .build(k)
                        .key("pair-open"),
                ),
        )
        .child(
            text(format!(
                "Pairing UI · {} · worker {}",
                s.pairing_url, s.worker_url
            ))
            .font(FONT_MONO)
            .color(k.c.text_muted),
        )
        .child(
            text(s.pairing_status.clone())
                .font(FONT_UI)
                .color(k.c.text_muted),
        );

    #[cfg(windows)]
    {
        if let Some(slot) = s.pair_slot.as_ref() {
            if rune::NativeView::is_supported() {
                pane = pane.child(
                    el()
                        .key("pair-webview")
                        .w_full()
                        .grow(1.0)
                        .min_h(0.0)
                        .native_view(slot),
                );
            } else {
                pane = pane.child(fallback_copy(k, s));
            }
        } else {
            pane = pane.child(fallback_copy(k, s));
        }
    }

    #[cfg(not(windows))]
    {
        pane = pane.child(fallback_copy(k, s));
    }

    pane
}

fn fallback_copy(k: &Kit, s: &State) -> El {
    let loopback_hint = pairing_url_looks_loopback(&s.pairing_url);

    col()
        .key("pair-fallback")
        .w_full()
        .gap(8.0)
        .child(
            text(fallback_headline())
                .font(FONT_UI)
                .color(k.c.text_base),
        )
        .child(
            text(format!(
                "Start the pairing UI with `bun run --filter @botbox/web dev`, then open {} (worker {}).",
                s.pairing_url, s.worker_url
            ))
            .font(FONT_UI)
            .color(k.c.text_muted),
        )
        .child(if loopback_hint {
            text(
                "On a physical Android device, 127.0.0.1 is the phone — use adb reverse tcp:8788 tcp:8788, or set BOTBOX_PAIRING_URL to your LAN host.",
            )
            .font(FONT_UI)
            .color(k.c.text_muted)
        } else {
            el().key("pair-loopback-skip").h(0.0)
        })
}

fn fallback_headline() -> &'static str {
    #[cfg(windows)]
    {
        "Embedded pairing browser is unavailable — open the pairing UI in a system browser."
    }
    #[cfg(not(windows))]
    {
        "This platform opens the pairing UI in the system browser (Windows embeds it)."
    }
}

fn pairing_url_looks_loopback(url: &str) -> bool {
    let Ok(parsed) = crate::stream::parse_worker_url(url) else {
        return false;
    };
    parsed.host == "127.0.0.1" || parsed.host == "localhost" || parsed.host == "::1"
}
