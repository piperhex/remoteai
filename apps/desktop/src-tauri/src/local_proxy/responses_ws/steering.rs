//! Some non-Lite CLI models acknowledge turn/steer without sending a wire interrupt.
//! Bind the RPC to exactly one live GUI create, never to whichever response is current
//! when the acknowledgement eventually arrives.
use super::*;
use crate::codex_gui::GuiState;
use std::sync::Weak;

#[derive(Default)]
pub(in crate::local_proxy) struct Registry(Mutex<Vec<Arc<Generation>>>);

#[derive(serde::Deserialize)]
pub(super) struct Metadata {
    request_kind: String,
    thread_id: String,
    turn_id: String,
}

struct Generation {
    key: Metadata,
    control: client::Control,
}

impl Metadata {
    pub(super) fn budget<R: Runtime>(&self, call: &ProxyCall<'_, R>) -> Option<RetryBudget> {
        let state = call.app.try_state::<GuiState>()?;
        state
            .proxy
            .retry_budgets
            .get(&self.thread_id, &self.turn_id)
    }
}

/// The registration spans a single create, including any internal recovery attempts.
pub(super) struct Registration<'a> {
    registry: &'a Registry,
    generation: Arc<Generation>,
}

impl Drop for Registration<'_> {
    fn drop(&mut self) {
        if let Ok(mut entries) = self.registry.0.lock() {
            entries.retain(|entry| !Arc::ptr_eq(entry, &self.generation));
        }
    }
}

pub(super) fn metadata<R: Runtime>(call: &ProxyCall<'_, R>, body: &Value) -> Option<Metadata> {
    if !matches!(call.origin, RequestOrigin::Gui) {
        return None;
    }
    let key: Metadata = serde_json::from_str(turn_metadata(body)?).ok()?;
    if key.request_kind != "turn"
        || header_value(&call.headers, "thread-id")? != key.thread_id
        || [&key.thread_id, &key.turn_id]
            .iter()
            .any(|id| id.trim().is_empty() || id.len() > MAX_CONTINUATION_SCOPE_ID_BYTES)
    {
        return None;
    }
    Some(key)
}

pub(super) fn register<'a, R: Runtime>(
    call: &ProxyCall<'a, R>,
    key: Option<Metadata>,
    control: &client::Control,
) -> Option<Registration<'a>> {
    let key = key?;
    if responses_lite::enabled(&call.headers) {
        return None;
    }
    let registry = &call.app.try_state::<GuiState>()?.inner().proxy.steering;
    let generation = Arc::new(Generation {
        key,
        control: control.clone(),
    });
    registry.0.lock().ok()?.push(generation.clone());
    Some(Registration {
        registry,
        generation,
    })
}

/// A late response cannot interrupt a new create, even within the same CLI turn.
pub(crate) struct PendingSteer(Weak<Generation>);

impl PendingSteer {
    pub(crate) fn capture<R: Runtime>(
        app: &tauri::AppHandle<R>,
        method: &str,
        params: &Value,
    ) -> Option<Self> {
        if method != "turn/steer" {
            return None;
        }
        let thread = params["threadId"].as_str()?;
        let turn = params["expectedTurnId"].as_str()?;
        let state = app.try_state::<GuiState>()?;
        let entries = state.proxy.steering.0.lock().ok()?;
        let mut matches = entries
            .iter()
            .filter(|entry| entry.key.thread_id == thread && entry.key.turn_id == turn);
        let target = matches.next()?;
        matches
            .next()
            .is_none()
            .then(|| Self(Arc::downgrade(target)))
    }

    pub(crate) fn accepted(self, result: &Value) {
        if let Some(target) = self.0.upgrade() {
            if result["turnId"].as_str() == Some(&target.key.turn_id) {
                target.control.interrupt();
            }
        }
    }
}
