//! Bounded replay for authenticated browser clients. Publishers run on background workers;
//! reads run in the web request worker and never touch files or the GUI process lock.
use std::{
    collections::{HashSet, VecDeque},
    sync::{Condvar, Mutex},
    time::Duration,
};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager};

mod observer;
pub(crate) use observer::{observer, stop_observers, HostedConnection, Observer};

const MAX_EVENTS: usize = 4096;
const MAX_EVENT_BYTES: usize = 8 * 1024 * 1024;

#[derive(Clone, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Cursor {
    stream_id: String,
    sequence: u64,
}

#[derive(Clone, Serialize)]
pub(crate) struct WebEvent {
    name: String,
    payload: Value,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct EventBatch {
    pub(crate) cursor: Cursor,
    reset: bool,
    events: Vec<WebEvent>,
    wait_supported: bool,
}

struct Entry {
    sequence: u64,
    bytes: usize,
    event: WebEvent,
}

struct EventLog {
    cursor: Cursor,
    bytes: usize,
    entries: VecDeque<Entry>,
}

impl Default for EventLog {
    fn default() -> Self {
        Self {
            cursor: Cursor {
                stream_id: uuid::Uuid::new_v4().to_string(),
                sequence: 0,
            },
            bytes: 0,
            entries: VecDeque::new(),
        }
    }
}

impl EventLog {
    fn push(&mut self, event: WebEvent, bytes: usize) {
        self.cursor.sequence += 1;
        self.bytes += bytes;
        self.entries.push_back(Entry {
            sequence: self.cursor.sequence,
            bytes,
            event,
        });
        while self.entries.len() > MAX_EVENTS || self.bytes > MAX_EVENT_BYTES {
            if let Some(entry) = self.entries.pop_front() {
                self.bytes -= entry.bytes;
            }
        }
    }

    fn read(&self, cursor: Option<Cursor>) -> EventBatch {
        let oldest = self
            .entries
            .front()
            .map_or(self.cursor.sequence, |entry| entry.sequence - 1);
        let reset = cursor.as_ref().is_some_and(|cursor| {
            cursor.stream_id != self.cursor.stream_id
                || cursor.sequence < oldest
                || cursor.sequence > self.cursor.sequence
        });
        let events = cursor.filter(|_| !reset).map_or_else(Vec::new, |cursor| {
            self.entries
                .iter()
                .filter(|entry| entry.sequence > cursor.sequence)
                .map(|entry| entry.event.clone())
                .collect()
        });
        EventBatch {
            cursor: self.cursor.clone(),
            reset,
            events,
            wait_supported: true,
        }
    }
}

#[derive(Default)]
pub(crate) struct WebEventState(
    Mutex<EventLog>,
    Mutex<HashSet<String>>,
    Mutex<HashSet<String>>,
    Condvar,
    std::sync::OnceLock<tokio::sync::watch::Sender<()>>,
    observer::Registry,
);

/// Subscribe before taking a cursor snapshot so a concurrent publish cannot be lost.
pub(crate) fn pushed<R: tauri::Runtime>(app: &AppHandle<R>) -> tokio::sync::watch::Receiver<()> {
    app.state::<WebEventState>()
        .4
        .get_or_init(|| tokio::sync::watch::channel(()).0)
        .subscribe()
}

#[tauri::command]
pub(crate) async fn codex_gui_watch(
    state: tauri::State<'_, WebEventState>,
    thread_ids: Vec<String>,
    full_detail_threads: Option<Vec<String>>,
) -> Result<(), String> {
    if thread_ids.len() > 256 || thread_ids.iter().any(|id| id.is_empty() || id.len() > 256) {
        return Err(super::error::GuiError::InvalidRequest.to_string());
    }
    let full_detail_threads = full_detail_threads.unwrap_or_default();
    if full_detail_threads
        .iter()
        .any(|id| !thread_ids.contains(id))
    {
        return Err(super::error::GuiError::InvalidRequest.to_string());
    }
    *state
        .2
        .lock()
        .map_err(|_| super::error::GuiError::Disconnected.to_string())? =
        full_detail_threads.into_iter().collect();
    *state
        .1
        .lock()
        .map_err(|_| super::error::GuiError::Disconnected.to_string())? =
        thread_ids.into_iter().collect();
    Ok(())
}

fn visible(event: WebEvent, viewed: &HashSet<String>) -> Option<WebEvent> {
    if event.name != "codex-gui-event" {
        return Some(event);
    }
    super::event_visibility::filter(event.payload, viewed)
        .and_then(super::tool_details::event)
        .map(|payload| WebEvent {
            name: event.name,
            payload,
        })
}

pub(crate) fn publish<R: tauri::Runtime>(
    app: &AppHandle<R>,
    name: &str,
    payload: impl Serialize + Clone,
) {
    let Ok(payload) = serde_json::to_value(payload) else {
        eprintln!("Codex GUI could not serialize a browser event");
        return;
    };
    let state = app.state::<WebEventState>();
    let viewed = match state.1.lock() {
        Ok(viewed) => viewed.clone(),
        Err(_) => {
            eprintln!("Codex GUI view subscriptions are unavailable");
            return;
        }
    };
    let event = WebEvent {
        name: name.to_owned(),
        payload,
    };
    // Older remote clients still need complete events. New GUI views receive summaries only.
    if name == "codex-gui-event" {
        let legacy = state
            .2
            .lock()
            .map(|ids| {
                super::event_visibility::thread_id(&event.payload)
                    .is_some_and(|id| ids.contains(id))
            })
            .unwrap_or(false);
        let transport =
            super::event_visibility::filter(event.payload.clone(), &viewed).and_then(|event| {
                if legacy {
                    Some(event)
                } else {
                    super::tool_details::event(event)
                }
            });
        if let Some(payload) = transport {
            if app
                .emit_to("main", "codex-gui-transport-event", payload)
                .is_err()
            {
                eprintln!("Codex GUI could not deliver a transport event");
            }
        }
    }
    if let Some(desktop) = visible(event.clone(), &viewed) {
        if app.emit_to("main", name, desktop.payload).is_err() {
            eprintln!("Codex GUI could not deliver a desktop event");
        }
    }
    record_event(&state, event);
}

fn record_event(state: &WebEventState, event: WebEvent) {
    let bytes = event.payload.to_string().len() + event.name.len();
    match state.0.lock() {
        Ok(mut log) => {
            log.push(event, bytes);
            state.3.notify_all();
            if let Some(push) = state.4.get() {
                push.send_replace(());
            }
        }
        Err(_) => eprintln!("Codex GUI browser event log is unavailable"),
    };
}

/// Do not replay the previous cloud login's private snapshots after an identity change.
pub(crate) fn forget_events<R: tauri::Runtime>(app: &AppHandle<R>, name: &str) {
    let Some(state) = app.try_state::<WebEventState>() else {
        return;
    };
    if let Ok(mut log) = state.0.lock() {
        log.entries.retain(|entry| entry.event.name != name);
        log.bytes = log.entries.iter().map(|entry| entry.bytes).sum();
    };
}

#[cfg(all(test, windows))]
pub(crate) fn poll(
    app: &AppHandle,
    cursor: Option<Cursor>,
    viewed: Option<Vec<String>>,
) -> Result<EventBatch, String> {
    poll_wait(app, cursor, viewed, None)
}

pub(crate) fn poll_wait<R: tauri::Runtime>(
    app: &AppHandle<R>,
    cursor: Option<Cursor>,
    viewed: Option<Vec<String>>,
    wait_ms: Option<u64>,
) -> Result<EventBatch, String> {
    let state = app.state::<WebEventState>();
    let mut batch = wait_batch(&state, cursor, wait_ms)?;
    // Each browser supplies its own interests; it must not change another viewer's subscription.
    if let Some(viewed) = viewed {
        let viewed = viewed.into_iter().collect();
        batch.events = batch
            .events
            .into_iter()
            .filter_map(|event| visible(event, &viewed))
            .collect();
    }
    Ok(batch)
}

fn wait_batch(
    state: &WebEventState,
    cursor: Option<Cursor>,
    wait_ms: Option<u64>,
) -> Result<EventBatch, String> {
    let log = state
        .0
        .lock()
        .map_err(|_| "Browser event stream is unavailable".to_string())?;
    let duration = Duration::from_millis(wait_ms.unwrap_or(0).min(25_000));
    // A predicate under the event-log lock avoids missing a publish between reading and sleeping.
    state
        .3
        .wait_timeout_while(log, duration, |log| {
            cursor.as_ref().is_some_and(|cursor| {
                cursor.stream_id == log.cursor.stream_id && cursor.sequence == log.cursor.sequence
            })
        })
        .map(|(log, _)| log.read(cursor))
        .map_err(|_| "暂时无法接收消息，请重新连接。".to_string())
}

/// Mirror only application events already exposed to the authenticated desktop UI.
pub(crate) fn install_backend_events(app: &AppHandle) {
    use tauri::Listener;
    for name in [
        "accounts-changed",
        "login-status",
        "token-usage-updated",
        "local-proxy-lan-keys-updated",
        "providers-changed",
        "cloud-session-expired",
        "theme-color-changed",
        "bubble-reset-display-changed",
        "bubble-style-changed",
    ] {
        let handle = app.clone();
        app.listen(name, move |event| {
            if let Ok(payload) = serde_json::from_str(event.payload()) {
                record_event(
                    &handle.state::<WebEventState>(),
                    WebEvent {
                        name: name.into(),
                        payload,
                    },
                );
            }
        });
    }
}

#[cfg(test)]
#[path = "web_tests.rs"]
mod tests;
