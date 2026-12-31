//! Cloud tags only wake the trusted release checker. They cannot select a package or its URL.
use super::{valid_version, CliUpdateState};
use serde_json::Value;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Mutex, OnceLock,
};
use tauri::{AppHandle, Manager, Runtime};
use tokio::sync::Notify;

#[derive(Default)]
pub(super) struct Triggers {
    tag: Mutex<Option<String>>,
    changed: Notify,
    fallback: OnceLock<()>,
    waiting: AtomicBool,
    idle: Notify,
}

impl Triggers {
    fn announce(&self, tag: &str) {
        let Some(version) = tag.strip_prefix("rust-v").filter(|v| valid_version(v)) else {
            return;
        };
        if let Ok(mut seen) = self.tag.lock() {
            if seen.as_deref() != Some(version) {
                *seen = Some(version.to_owned());
                self.changed.notify_one();
            }
        }
    }

    pub(super) async fn changed(&self) -> Option<String> {
        self.changed.notified().await;
        self.tag.lock().ok()?.clone()
    }

    pub(super) fn waiting(&self, waiting: bool) {
        self.waiting.store(waiting, Ordering::Release);
    }

    pub(super) async fn idle(&self) {
        self.idle.notified().await;
    }
}

pub(crate) fn client_update<R: Runtime>(app: &AppHandle<R>, topic: &str, data: &Value) {
    let Some(state) = app.try_state::<CliUpdateState>() else {
        return;
    };
    match topic {
        "releases" => {
            if let Some(tag) = data["codexCli"].as_str() {
                state.triggers.announce(tag);
            }
        }
        // One bootstrap on older servers. A disconnect or an empty new payload is not a trigger.
        "unavailable" => {
            state
                .triggers
                .fallback
                .get_or_init(|| state.resume.notify_one());
        }
        _ => {}
    }
}

/// A background download completed during a turn. Retry local activation without an online check.
pub(crate) fn turn_completed<R: Runtime>(app: &AppHandle<R>) {
    if let Some(state) = app.try_state::<CliUpdateState>() {
        if state.triggers.waiting.load(Ordering::Acquire) {
            state.triggers.idle.notify_one();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use futures_util::FutureExt;
    use serde_json::json;

    #[tokio::test]
    async fn reconnect_does_not_redownload_and_completion_only_retries_activation() {
        let app = tauri::test::mock_app();
        app.manage(CliUpdateState::default());
        let handle = app.handle();
        let state = handle.state::<CliUpdateState>();
        let send = |tag| client_update(handle, "releases", &json!({"codexCli":tag}));
        send("bad");
        assert!(state.triggers.changed().now_or_never().is_none());
        send("rust-v0.161.0");
        assert_eq!(state.triggers.changed().await.as_deref(), Some("0.161.0"));
        send("rust-v0.161.0");
        assert!(state.triggers.changed().now_or_never().is_none());
        send("rust-v0.162.0");
        assert_eq!(state.triggers.changed().await.as_deref(), Some("0.162.0"));
        turn_completed(handle);
        assert!(state.triggers.idle().now_or_never().is_none());
        state.triggers.waiting(true);
        turn_completed(handle);
        assert!(state.triggers.idle().now_or_never().is_some());
        assert!(state.triggers.changed().now_or_never().is_none());
        client_update(handle, "unavailable", &Value::Null);
        assert!(state.resume.notified().now_or_never().is_some());
        client_update(handle, "unavailable", &Value::Null);
        assert!(state.resume.notified().now_or_never().is_none());
    }
}
