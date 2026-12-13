//! Pair tab: embed apps/web pairing UI on Windows via NativeView + wry.

use rune::{El, TextStyle, col, el, text};
use rune_kit::Kit;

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

pub fn pair_pane(k: &Kit, s: &State) -> El {
    let mut pane = col()
        .key("pair")
        .w_full()
        .grow(1.0)
        .min_h(0.0)
        .padding(12.0)
        .gap(8.0)
        .fill(k.c.bg_base)
        .child(text("Pair").font(FONT_UI_SEMIBOLD).color(k.c.text_base))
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
    col()
        .key("pair-fallback")
        .w_full()
        .gap(6.0)
        .child(
            text("Embedded pairing browser is Windows-only in this cut.")
                .font(FONT_UI)
                .color(k.c.text_base),
        )
        .child(
            text(format!(
                "Open {} in a browser while the worker is at {}.",
                s.pairing_url, s.worker_url
            ))
            .font(FONT_UI)
            .color(k.c.text_muted),
        )
}
