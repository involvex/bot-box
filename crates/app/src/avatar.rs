//! Procedural agent avatars driven by live shell state.
//!
//! Looks are hashed from `agent.id`. Moods follow signals the shell already has:
//! worker/runner health, the selected agent's stream, tool calls, pending queue
//! items, errors, and agent messages. Non-selected agents have no stream today,
//! so they only show sleep, idle, attention, or a short gesture.

use std::time::Duration;

use rune::{el, text, Color, El, Spring, TextStyle, Tx};
use rune_kit::Kit;

use crate::State;

const SPRING: Spring = Spring::new(0.28, 0.0);
const AWAKE_STEP: f64 = 1.0 / 12.0;
const SLEEP_STEP: f64 = 0.5;
const BLINK_PERIOD: f64 = 3.4;
const BLINK_HOLD: f64 = 0.12;
const INK: Color = Color {
    r: 0.08,
    g: 0.07,
    b: 0.09,
    a: 1.0,
};

const PASTELS: [Color; 6] = [
    Color {
        r: 0.49,
        g: 0.72,
        b: 0.85,
        a: 1.0,
    },
    Color {
        r: 0.91,
        g: 0.60,
        b: 0.48,
        a: 1.0,
    },
    Color {
        r: 0.56,
        g: 0.77,
        b: 0.60,
        a: 1.0,
    },
    Color {
        r: 0.73,
        g: 0.63,
        b: 0.86,
        a: 1.0,
    },
    Color {
        r: 0.91,
        g: 0.77,
        b: 0.47,
        a: 1.0,
    },
    Color {
        r: 0.91,
        g: 0.61,
        b: 0.72,
        a: 1.0,
    },
];

/// Continuous face the avatar holds until the underlying signal changes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Mood {
    Sleep,
    Idle,
    Think,
    Speak,
    Work,
    Attention,
    Error,
}

impl Mood {
    pub fn label(self, tool: Option<&str>) -> String {
        match self {
            Self::Sleep => "asleep".into(),
            Self::Idle => "idle".into(),
            Self::Think => "thinking…".into(),
            Self::Speak => "speaking".into(),
            Self::Work => match tool.filter(|name| !name.is_empty()) {
                Some(name) => format!("working · {name}"),
                None => "working".into(),
            },
            Self::Attention => "needs approval".into(),
            Self::Error => "error".into(),
        }
    }
}

/// One-shot pose that returns to the current mood when it expires.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Gesture {
    Hop,
    Glance,
    Startle,
}

#[derive(Clone, Debug, PartialEq)]
pub struct GestureStamp {
    pub kind: Gesture,
    pub until: f64,
    pub agent_id: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Aspect {
    Round,
    Capsule,
    Pebble,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Accessory {
    None,
    Sprout,
    Ears,
}

/// Stable look derived from an agent id. No persistence.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct AvatarLook {
    pub palette_idx: usize,
    pub aspect: Aspect,
    pub radius_frac: f32,
    pub accessory: Accessory,
}

pub fn look_for(agent_id: &str) -> AvatarLook {
    let hash = fnv1a(agent_id);
    let aspect = match hash % 3 {
        0 => Aspect::Round,
        1 => Aspect::Capsule,
        _ => Aspect::Pebble,
    };
    let accessory = match (hash >> 8) % 3 {
        1 => Accessory::Sprout,
        2 => Accessory::Ears,
        _ => Accessory::None,
    };
    let radius_frac = match aspect {
        Aspect::Round => 0.50,
        Aspect::Capsule => 0.46,
        Aspect::Pebble => 0.38,
    };
    AvatarLook {
        palette_idx: ((hash >> 3) as usize) % PASTELS.len(),
        aspect,
        radius_frac,
        accessory,
    }
}

fn fnv1a(value: &str) -> u32 {
    let mut hash = 0x811c_9dc5u32;
    for byte in value.as_bytes() {
        hash ^= u32::from(*byte);
        hash = hash.wrapping_mul(0x0100_0193);
    }
    hash
}

/// Mood for one agent. Attention wins so a pending approval stays visible.
pub fn mood_for(state: &State, agent_index: usize) -> Mood {
    let Some(agent) = state.agents.get(agent_index) else {
        return Mood::Sleep;
    };
    if pending_for(state, &agent.id, agent_index == state.agent_index) {
        return Mood::Attention;
    }
    if agent_index == state.agent_index {
        if state
            .avatar_error_agent
            .as_deref()
            .is_some_and(|id| id == agent.id)
        {
            return Mood::Error;
        }
        if state.streaming {
            if state.avatar_tool.is_some() {
                return Mood::Work;
            }
            if !state.turn_assistant.is_empty() {
                return Mood::Speak;
            }
            return Mood::Think;
        }
    }
    if !state.worker_online || state.runner_status != "connected" {
        return Mood::Sleep;
    }
    Mood::Idle
}

fn pending_for(state: &State, agent_id: &str, selected: bool) -> bool {
    state.queue_items.iter().any(|item| {
        item.is_pending() && (item.agent_id == agent_id || (item.agent_id.is_empty() && selected))
    })
}

pub fn active_gesture(state: &State, agent_id: &str) -> Option<Gesture> {
    state.avatar_gesture.as_ref().and_then(|stamp| {
        if stamp.agent_id == agent_id && state.avatar_now < stamp.until {
            Some(stamp.kind)
        } else {
            None
        }
    })
}

pub fn stamp_gesture(state: &mut State, kind: Gesture, agent_id: &str, duration: f64) {
    if agent_id.is_empty() {
        return;
    }
    state.avatar_gesture = Some(GestureStamp {
        kind,
        until: state.avatar_now + duration,
        agent_id: agent_id.to_string(),
    });
}

/// Quantized animation phase. Awake faces step ~12 times a second; sleep is slower.
pub fn phase_tick(now: f64, sleep: bool) -> u64 {
    let step = if sleep { SLEEP_STEP } else { AWAKE_STEP };
    if !now.is_finite() || now <= 0.0 {
        return 0;
    }
    (now / step).floor() as u64
}

pub fn blinking(now: f64, agent_id: &str) -> bool {
    if !now.is_finite() {
        return false;
    }
    let offset = f64::from(fnv1a(agent_id) % 1000) / 1000.0 * BLINK_PERIOD;
    let cycle = (now + offset).rem_euclid(BLINK_PERIOD);
    cycle < BLINK_HOLD
}

fn next_wake(state: &State) -> Duration {
    let any_awake =
        state.agents.iter().enumerate().any(|(index, _)| {
            mood_for(state, index) != Mood::Sleep || state.avatar_gesture.is_some()
        });
    if any_awake {
        Duration::from_secs_f64(AWAKE_STEP)
    } else {
        Duration::from_secs_f64(SLEEP_STEP)
    }
}

fn pending_ids(state: &State) -> Vec<String> {
    let mut ids = Vec::new();
    for item in &state.queue_items {
        if !item.is_pending() {
            continue;
        }
        let id = if item.agent_id.is_empty() {
            state
                .agents
                .get(state.agent_index)
                .map(|agent| agent.id.clone())
                .unwrap_or_default()
        } else {
            item.agent_id.clone()
        };
        if !id.is_empty() && !ids.iter().any(|seen| seen == &id) {
            ids.push(id);
        }
    }
    ids
}

/// Advance the avatar clock, expire gestures, and ask the host for the next tick.
pub fn poll(state: &mut State, now: f64, tx: &mut Tx) -> bool {
    let sleep_all = state
        .agents
        .iter()
        .enumerate()
        .all(|(index, _)| mood_for(state, index) == Mood::Sleep);
    let before = phase_tick(state.avatar_now, sleep_all);
    let gesture_before = state.avatar_gesture.clone();
    state.avatar_now = now;
    if state
        .avatar_gesture
        .as_ref()
        .is_some_and(|stamp| now >= stamp.until)
    {
        state.avatar_gesture = None;
    }
    let pending = pending_ids(state);
    for id in &pending {
        if !state.avatar_seen_pending.iter().any(|seen| seen == id) {
            stamp_gesture(state, Gesture::Startle, id, 0.55);
        }
    }
    state.avatar_seen_pending = pending;
    tx.wake_after(next_wake(state));
    let after = phase_tick(state.avatar_now, sleep_all);
    before != after || gesture_before != state.avatar_gesture
}

fn body_size(look: AvatarLook, slot: f32, breath: f32) -> (f32, f32) {
    let (base_w, base_h) = match look.aspect {
        Aspect::Round => (slot * 0.78, slot * 0.78),
        Aspect::Capsule => (slot * 0.62, slot * 0.86),
        Aspect::Pebble => (slot * 0.88, slot * 0.68),
    };
    (base_w * (1.0 + breath), base_h * (1.0 - breath * 0.65))
}

fn breath_at(now: f64, mood: Mood) -> f32 {
    let speed = match mood {
        Mood::Sleep => 0.7,
        Mood::Attention => 5.2,
        Mood::Speak => 3.4,
        Mood::Think | Mood::Work => 2.2,
        Mood::Idle | Mood::Error => 1.6,
    };
    let amp = if mood == Mood::Sleep { 0.03 } else { 0.07 };
    ((now * speed).sin() as f32) * amp
}

fn gaze(mood: Mood, gesture: Option<Gesture>) -> (f32, f32) {
    if gesture == Some(Gesture::Glance) {
        return (0.10, 0.0);
    }
    match mood {
        Mood::Think => (0.0, -0.08),
        Mood::Work => (0.02, 0.08),
        Mood::Speak => (0.0, 0.02),
        Mood::Error => (-0.04, 0.04),
        Mood::Attention => (0.0, -0.02),
        Mood::Sleep | Mood::Idle => (0.0, 0.0),
    }
}

/// Draw one avatar into a fixed slot so the surrounding layout does not reflow.
pub fn avatar_el(
    k: &Kit,
    agent_id: &str,
    mood: Mood,
    gesture: Option<Gesture>,
    now: f64,
    size: f32,
    key: impl Into<String>,
) -> El {
    let look = look_for(agent_id);
    let hero = size >= 40.0;
    let breath = breath_at(now, mood);
    let (body_w, body_h) = body_size(look, size, breath);
    let hop = if gesture == Some(Gesture::Hop) {
        -size * 0.10
    } else if mood == Mood::Sleep {
        size * 0.06
    } else {
        0.0
    };
    let startle = if gesture == Some(Gesture::Startle) {
        size * 0.04
    } else {
        0.0
    };
    let left = ((size - body_w) * 0.5 + startle).max(0.0);
    let top = ((size - body_h) * 0.5 + hop).max(0.0);
    let radius = (body_w.min(body_h) * look.radius_frac).max(2.0);
    let mut fill = PASTELS[look.palette_idx];
    if mood == Mood::Sleep {
        fill = fill.alpha(0.72);
    } else if mood == Mood::Error {
        fill = fill.alpha(0.88);
    }

    let eye_w = (size * if hero { 0.11 } else { 0.13 }).max(2.0);
    let eye_h = if mood == Mood::Sleep || blinking(now, agent_id) {
        (size * 0.035).max(1.5)
    } else {
        (size * if hero { 0.16 } else { 0.18 }).max(3.0)
    };
    let (gaze_x, gaze_y) = gaze(mood, gesture);
    let eye_y = body_h * 0.36 + gaze_y * size;
    let eye_gap = body_w * 0.16;
    let left_eye_x = body_w * 0.5 - eye_gap - eye_w + gaze_x * size;
    let right_eye_x = body_w * 0.5 + eye_gap + gaze_x * size;

    let mouth = mouth_el(mood, now, body_w, body_h, hero);
    let mut body = el()
        .absolute(left, top)
        .size(body_w, body_h)
        .radius(radius)
        .fill(fill)
        .shadow(1.0, if hero { 8.0 } else { 3.0 }, k.c.bg_deep.alpha(0.35))
        .motion(SPRING)
        .child(
            el().absolute(left_eye_x.max(1.0), eye_y.max(1.0))
                .size(eye_w, eye_h)
                .radius(eye_h * 0.5)
                .fill(INK)
                .motion(SPRING),
        )
        .child(
            el().absolute(right_eye_x.max(1.0), eye_y.max(1.0))
                .size(eye_w, eye_h)
                .radius(eye_h * 0.5)
                .fill(INK)
                .motion(SPRING),
        )
        .child(mouth);

    if hero {
        body = body.children(accessory_el(look, body_w, fill));
    }

    let mut slot = el().key(key.into()).size(size, size).child(body);
    if mood == Mood::Attention {
        let badge = (size * 0.28).max(6.0);
        slot = slot.child(
            el().absolute(size - badge, 0.0)
                .size(badge, badge)
                .radius(badge * 0.5)
                .fill(k.c.bg_accent)
                .child(
                    text("!")
                        .font(TextStyle::new((badge * 0.7).max(8.0), 700.0))
                        .color(k.c.text_inverse),
                ),
        );
    }
    if hero && mood == Mood::Sleep {
        slot = slot.child(
            text("z")
                .font(TextStyle::new(11.0, 600.0))
                .color(k.c.text_muted)
                .absolute(size * 0.72, size * 0.02 + (now * 1.4).sin() as f32),
        );
    }
    slot
}

fn mouth_el(mood: Mood, now: f64, body_w: f32, body_h: f32, hero: bool) -> El {
    let mouth_w = body_w * if mood == Mood::Speak { 0.28 } else { 0.22 };
    let mouth_h = match mood {
        Mood::Speak => {
            let open = 0.08 + 0.06 * ((now * 9.0).sin().abs() as f32);
            (body_h * open).max(2.0)
        }
        Mood::Sleep => (body_h * 0.04).max(1.5),
        Mood::Error => (body_h * 0.05).max(1.5),
        Mood::Think => (body_h * 0.035).max(1.5),
        _ => (body_h * 0.06).max(2.0),
    };
    let x = if mood == Mood::Think {
        body_w * 0.46
    } else if mood == Mood::Error {
        body_w * 0.34
    } else {
        (body_w - mouth_w) * 0.5
    };
    let y = body_h * if hero { 0.64 } else { 0.62 };
    el().absolute(x, y)
        .size(mouth_w, mouth_h)
        .radius(mouth_h * 0.5)
        .fill(INK)
        .motion(SPRING)
}

fn accessory_el(look: AvatarLook, body_w: f32, fill: Color) -> Option<El> {
    match look.accessory {
        Accessory::None => None,
        Accessory::Sprout => Some(
            el().absolute(body_w * 0.42, -3.0)
                .size(body_w * 0.16, body_w * 0.22)
                .radius(body_w * 0.08)
                .fill(fill),
        ),
        Accessory::Ears => Some(
            el().absolute(body_w * 0.08, -2.0)
                .size(body_w * 0.18, body_w * 0.16)
                .radius(body_w * 0.08)
                .fill(fill),
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::queue::QueueItem;
    use crate::State;

    fn online(state: &mut State) {
        state.worker_online = true;
        state.runner_status = "connected".into();
    }

    #[test]
    fn identity_is_stable_for_the_same_agent_id() {
        let a = look_for("agent_1");
        let b = look_for("agent_1");
        let c = look_for("agent_2");
        assert_eq!(a, b);
        assert_ne!(a.palette_idx, c.palette_idx);
        assert!(a.palette_idx < PASTELS.len());
    }

    #[test]
    fn offline_agents_sleep_until_the_runner_connects() {
        let state = State::default();
        assert_eq!(mood_for(&state, 0), Mood::Sleep);
        let mut awake = State::default();
        online(&mut awake);
        assert_eq!(mood_for(&awake, 0), Mood::Idle);
        assert_eq!(mood_for(&awake, 1), Mood::Idle);
    }

    #[test]
    fn selected_stream_moves_from_think_to_speak_to_work() {
        let mut state = State::default();
        online(&mut state);
        state.streaming = true;
        assert_eq!(mood_for(&state, 0), Mood::Think);
        assert_eq!(mood_for(&state, 1), Mood::Idle);
        state.turn_assistant = "Hi".into();
        assert_eq!(mood_for(&state, 0), Mood::Speak);
        state.avatar_tool = Some("bash".into());
        assert_eq!(mood_for(&state, 0), Mood::Work);
        assert_eq!(Mood::Work.label(Some("bash")), "working · bash");
    }

    #[test]
    fn pending_approval_overrides_speaking_for_that_agent() {
        let mut state = State::default();
        online(&mut state);
        state.streaming = true;
        state.turn_assistant = "Hi".into();
        state.queue_items.push(QueueItem {
            task_id: "perm_ask".into(),
            agent_id: "agent_1".into(),
            status: "pending".into(),
            detail: "bash".into(),
        });
        assert_eq!(mood_for(&state, 0), Mood::Attention);
        assert_eq!(mood_for(&state, 1), Mood::Idle);
    }

    #[test]
    fn error_latch_shows_on_the_named_agent() {
        let mut state = State::default();
        online(&mut state);
        state.avatar_error_agent = Some("agent_1".into());
        assert_eq!(mood_for(&state, 0), Mood::Error);
        assert_eq!(mood_for(&state, 1), Mood::Idle);
    }

    #[test]
    fn blink_and_phase_stay_inside_their_windows() {
        assert!(!blinking(0.0, "agent_1") || blinking(0.05, "agent_1"));
        let mut saw_blink = false;
        let mut saw_open = false;
        for step in 0..80 {
            let now = f64::from(step) * 0.05;
            if blinking(now, "agent_1") {
                saw_blink = true;
            } else {
                saw_open = true;
            }
        }
        assert!(saw_blink && saw_open);
        assert_eq!(phase_tick(0.0, false), 0);
        assert!(phase_tick(1.0, false) > phase_tick(0.2, false));
        assert!(phase_tick(1.0, true) < phase_tick(1.0, false));
    }

    #[test]
    fn gesture_expires_after_its_deadline() {
        let mut state = State::default();
        stamp_gesture(&mut state, Gesture::Hop, "agent_1", 0.4);
        state.avatar_now = 0.2;
        assert_eq!(active_gesture(&state, "agent_1"), Some(Gesture::Hop));
        state.avatar_now = 0.5;
        assert_eq!(active_gesture(&state, "agent_1"), None);
    }
}
