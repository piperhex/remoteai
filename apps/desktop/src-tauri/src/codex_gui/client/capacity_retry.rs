use std::sync::atomic::Ordering;

use serde_json::{json, Value};

use super::{context_change::continuation_params, Client, GuiError, GuiEvent, Result};
use crate::local_proxy::gui_capacity_retry::deadline;

pub(super) fn attach_deadline(event: &mut GuiEvent) {
    if event.method != "error" || event.params["willRetry"] != true {
        return;
    }
    let Some(deadline) = event.params["threadId"].as_str().and_then(deadline) else {
        return;
    };
    if let Some(error) = event.params["error"].as_object_mut() {
        error.insert("retryAtMs".into(), deadline.into());
    }
}

impl Client {
    pub(super) async fn retry_capacity(
        &self,
        params: &Value,
        current_deadline: impl Fn(&str) -> Option<u64>,
    ) -> Result<Value> {
        let id = params["threadId"]
            .as_str()
            .ok_or(GuiError::InvalidRequest)?;
        let turn = params["turnId"].as_str().ok_or(GuiError::InvalidRequest)?;
        let expected = params["retryAtMs"]
            .as_u64()
            .ok_or(GuiError::InvalidRequest)?;
        let state = self.context_capacity.thread(id).await;
        let stops = state.stops.load(Ordering::Acquire);
        // Local clicks, remote clicks and normal sends all serialize on this conversation.
        let _guard = state.applied.lock().await;
        let waiting = self
            .live_history
            .lock()
            .map_err(|_| GuiError::Disconnected)?
            .waiting_for_capacity(id, turn, expected);
        if !waiting || current_deadline(id) != Some(expected) {
            return Ok(json!(false));
        }
        let snapshot = self.context_snapshot(id).await?;
        let continuation =
            continuation_params(id, &snapshot, state.last_start.lock().await.as_ref());
        let current = self.active_turns.lock().await.get(id).cloned();
        if current.as_deref() != Some(turn)
            || current_deadline(id) != Some(expected)
            || stops != state.stops.load(Ordering::Acquire)
            || !self.interrupt_exact(id, turn).await?
        {
            return Ok(json!(false));
        }
        if self.active_turns.lock().await.contains_key(id)
            || stops != state.stops.load(Ordering::Acquire)
        {
            return Ok(json!(false));
        }
        self.request_raw("turn/start", continuation).await?;
        Ok(json!(true))
    }
}
