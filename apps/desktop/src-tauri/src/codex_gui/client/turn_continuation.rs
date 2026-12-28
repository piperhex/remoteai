//! Targeted interruptions and continuation parameters for retrying a stalled turn.
use serde_json::{json, Value};
use tokio::time::{sleep, timeout, Duration};

use super::{context_capacity::idle_snapshot, Client};
use crate::codex_gui::error::{GuiError, Result};

const INTERRUPT_EVENT_TIMEOUT: Duration = Duration::from_secs(10);
const INTERRUPT_EVENT_POLL: Duration = Duration::from_millis(20);

impl Client {
    pub(in crate::codex_gui) async fn context_snapshot(&self, id: &str) -> Result<Value> {
        let mut params = json!({"threadId": id, "excludeTurns": true});
        crate::codex_gui::home::scope_thread_request("thread/resume", &mut params);
        self.request_raw("thread/resume", params).await
    }

    pub(in crate::codex_gui) async fn interrupt_exact(
        &self,
        id: &str,
        turn_id: &str,
    ) -> Result<bool> {
        // A nonempty turn id is acknowledged only after the CLI has stopped that specific turn.
        match self
            .request_raw("turn/interrupt", json!({"threadId": id, "turnId": turn_id}))
            .await
        {
            Ok(_) => {}
            Err(GuiError::Rpc) if idle_snapshot(id, &self.context_snapshot(id).await?)? => {
                // A turn that finished naturally before the interrupt must not be restarted.
                return Ok(false);
            }
            Err(error) => return Err(error),
        }
        // The CLI acknowledges interruption before publishing turn/completed. Wait for our event reader
        // to observe completion before testing its active-turn map or unloading the conversation.
        timeout(INTERRUPT_EVENT_TIMEOUT, async {
            while self.active_turns.lock().await.get(id).map(String::as_str) == Some(turn_id) {
                sleep(INTERRUPT_EVENT_POLL).await;
            }
        })
        .await
        .map_err(|_| GuiError::Timeout)?;
        Ok(true)
    }
}

pub(super) fn continuation_overrides(params: &Value) -> Value {
    let mut overrides = json!({});
    for key in [
        "summary",
        "personality",
        "outputSchema",
        "collaborationMode",
        "serviceTierForTurn",
    ] {
        if let Some(value) = params.get(key) {
            overrides[key] = value.clone();
        }
    }
    overrides
}

pub(super) fn continuation_params(id: &str, snapshot: &Value, previous: Option<&Value>) -> Value {
    let mut params = json!({"threadId": id,
        "input": [{"type": "text", "text": "请继续完成刚才中断的任务。"}]});
    if let Some(previous) = previous {
        for (key, value) in continuation_overrides(previous)
            .as_object()
            .into_iter()
            .flatten()
        {
            params[key] = value.clone();
        }
    }
    for key in [
        "model",
        "serviceTier",
        "approvalPolicy",
        "approvalsReviewer",
    ] {
        if let Some(value) = snapshot.get(key) {
            params[key] = value.clone();
        }
    }
    if let Some(effort) = snapshot.get("reasoningEffort") {
        params["effort"] = effort.clone();
    }
    // Collaboration settings take precedence over the top-level model and effort.
    if params["collaborationMode"]["settings"].is_object() {
        params["collaborationMode"]["settings"]["model"] = snapshot["model"].clone();
        params["collaborationMode"]["settings"]["reasoning_effort"] =
            snapshot["reasoningEffort"].clone();
    }
    params
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn continuation_retains_task_settings_but_never_replays_the_original_input() {
        let snapshot = json!({"model": "live-model", "reasoningEffort": "high",
            "approvalPolicy": "on-request", "approvalsReviewer": "user", "serviceTier": "fast"});
        let previous = json!({"input": [{"text": "run a payment"}], "model": "old-model",
            "outputSchema": {"type": "object"}, "serviceTierForTurn": "default",
            "collaborationMode": {"mode": "plan", "settings": {
                "model": "old-model", "reasoning_effort": "low", "developer_instructions": "retain"}}});
        let params = continuation_params("one", &snapshot, Some(&previous));
        assert_eq!(
            params["input"],
            json!([{"type": "text", "text": "请继续完成刚才中断的任务。"}])
        );
        assert_eq!(
            params["collaborationMode"]["settings"],
            json!({"model": "live-model",
            "reasoning_effort": "high", "developer_instructions": "retain"})
        );
        assert_eq!(params["outputSchema"], previous["outputSchema"]);
        assert_eq!(params["serviceTierForTurn"], "default");
        assert_eq!(params["approvalPolicy"], "on-request");
        assert!(params.get("permissions").is_none());
        assert!(params.get("sandboxPolicy").is_none());
    }
}
