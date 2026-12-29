//! Raw output never enters the shared GUI event stream. Wake just the open detail
//! views after the live tail has incorporated a change, then send private snapshots.
use super::{Registry, Watch};
use serde_json::Value;
use std::{
    sync::{Arc, Mutex},
    time::Duration,
};
use tauri::{AppHandle, Manager};
use tokio::sync::watch;

struct Interest {
    thread: String,
    turn: String,
    item: String,
    signal: watch::Sender<()>,
}

#[derive(Default)]
pub(super) struct Interests(Mutex<Vec<Interest>>);

impl Interests {
    pub(super) fn observe(&self, thread: &str, turn: &str, item: &str) -> watch::Receiver<()> {
        let (signal, updates) = watch::channel(());
        let mut interests = self.0.lock().unwrap_or_else(|e| e.into_inner());
        interests.retain(|entry| !entry.signal.is_closed());
        interests.push(Interest {
            thread: thread.into(),
            turn: turn.into(),
            item: item.into(),
            signal,
        });
        updates
    }

    fn changed(&self, method: &str, params: &Value) {
        let Some(thread) = params["threadId"].as_str() else {
            return;
        };
        let Some(turn) = params["turnId"]
            .as_str()
            .or_else(|| params["turn"]["id"].as_str())
        else {
            return;
        };
        let item = params["itemId"]
            .as_str()
            .or_else(|| params["item"]["id"].as_str());
        self.0
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .retain(|entry| {
                if entry.signal.is_closed() {
                    return false;
                }
                if thread == entry.thread
                    && turn == entry.turn
                    && (method == "turn/completed" || item == Some(entry.item.as_str()))
                {
                    entry.signal.send_replace(());
                }
                true
            });
    }
}

pub(crate) fn tool_event(app: &AppHandle, method: &str, params: &Value) {
    if matches!(
        method,
        "item/started"
            | "item/completed"
            | "item/commandExecution/outputDelta"
            | "item/fileChange/outputDelta"
            | "item/mcpToolCall/progress"
            | "turn/completed"
    ) {
        if let Some(registry) = app.try_state::<Arc<Registry>>() {
            registry.details.changed(method, params);
        }
    }
}

pub(super) async fn push(view: &Watch, registry: &Registry, mut updates: watch::Receiver<()>) {
    loop {
        // Register before reading to keep notifications that arrive during a slow first snapshot.
        updates.borrow_and_update();
        let Ok(snapshot) = registry.sample(&view.app, &view.source).await else {
            view.send(None);
            return;
        };
        if !view.send(Some(&snapshot))
            || matches!(
                snapshot["item"]["status"].as_str(),
                Some("completed" | "failed" | "declined" | "interrupted")
            )
        {
            return;
        }
        drop(snapshot);
        if updates.changed().await.is_err() {
            return;
        }
        // Coalesce bursts of deltas. Quiet commands never trigger a read.
        tokio::time::sleep(Duration::from_millis(250)).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn only_matching_open_details_are_notified_and_bursts_are_coalesced() {
        let interests = Interests::default();
        let mut first = interests.observe("a", "turn", "x");
        let other = interests.observe("a", "turn", "y");
        let elsewhere = interests.observe("b", "turn", "x");
        let different_turn = interests.observe("a", "other", "x");
        let delta = json!({"threadId":"a","turnId":"turn","itemId":"x"});
        interests.changed("item/commandExecution/outputDelta", &delta);
        interests.changed("item/mcpToolCall/progress", &delta);
        assert!(first.has_changed().unwrap());
        first.borrow_and_update();
        assert!(!first.has_changed().unwrap());
        assert!(!other.has_changed().unwrap());
        interests.changed(
            "item/completed",
            &json!({"threadId":"a","turnId":"turn","item":{"id":"x"}}),
        );
        assert!(first.has_changed().unwrap());
        assert!(!other.has_changed().unwrap());
        drop(first);
        interests.changed(
            "turn/completed",
            &json!({"threadId":"a","turn":{"id":"turn"}}),
        );
        assert!(other.has_changed().unwrap());
        assert!(!elsewhere.has_changed().unwrap());
        assert!(!different_turn.has_changed().unwrap());
        assert_eq!(interests.0.lock().unwrap().len(), 3);
    }
}
