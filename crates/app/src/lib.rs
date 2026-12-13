#![forbid(unsafe_code)]

mod protocol;
mod view;

use rune::AppSpec;

pub use view::view;

pub const TITLE: &str = "Bot Box";

#[derive(Clone)]
pub struct State {
    pub nav: usize,
    pub provider: usize,
    pub stream: String,
    pub prompt: String,
    pub queue_open: bool,
    pub queue_items: Vec<String>,
    pub runner_status: String,
}

impl Default for State {
    fn default() -> Self {
        Self {
            nav: 0,
            provider: 0,
            stream: String::new(),
            prompt: String::new(),
            queue_open: false,
            queue_items: Vec::new(),
            runner_status: "disconnected".into(),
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
            _ => "OpenAI",
        }
    }
}

pub fn desktop_spec() -> AppSpec<State> {
    AppSpec::new(TITLE, (1100.0, 720.0), State::default, view::view)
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
        assert!(rt.find("stream").is_some());
        assert!(rt.find("runner-badge").is_some());
        assert!(rt.find("providers").is_some());
        assert!(rt.find("content").is_some());
    }

    #[test]
    fn queue_toggle_opens_drawer() {
        let mut rt = Runtime::new(
            State::default(),
            view::view,
            (1100.0, 720.0),
            Env::new(true, 2.0),
        );
        rt.frame(0.0);
        let (x, y) = rt.find("queue-toggle").expect("queue-toggle");
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        rt.frame(1.0 / 60.0);
        assert!(rt.state.queue_open);
        assert!(rt.find("queue-drawer").is_some());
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
        assert!(rt.find("content").is_some());
        assert!(rt.find("toolbar").is_some());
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
        let (x, y) = rt.find("send").expect("send");
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        rt.frame(1.0 / 60.0);
        assert!(!rt.state.stream.is_empty());
        assert!(!rt.state.prompt.is_empty());
    }
}

#[cfg(target_os = "android")]
pub fn start() {
    rune::App::new(AppSpec::new(
        TITLE,
        (390.0, 844.0),
        State::default,
        view::view,
    ))
    .run();
}

#[cfg(target_os = "android")]
rune::android_main!(start);
