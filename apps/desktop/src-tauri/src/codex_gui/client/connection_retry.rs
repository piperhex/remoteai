//! Continue a live Agent Hub interruption once on the host, regardless of how
//! many viewers are subscribed. History loads never enter this state machine.
use super::{
    context_capacity::idle_snapshot, turn_continuation::continuation_params, Client, GuiEvent,
    Result,
};
use crate::{
    codex_gui::{history_access, queue_store, GuiState},
    local_proxy::gui_runtime::RetryBudget,
};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    sync::{atomic::Ordering, Arc},
};
use tauri::Manager;
use tokio::{
    sync::Mutex,
    time::{sleep_until, Duration, Instant},
};

#[derive(Default)]
pub(super) struct Retries(Mutex<HashMap<String, Phase>>);

enum Phase {
    Running { turn: String, budget: RetryBudget },
    Waiting(Arc<Ticket>),
    Starting(Arc<Ticket>),
}

struct Ticket {
    thread: String,
    turn: String,
    error: String,
    budget: RetryBudget,
    attempt: usize,
    retry_at_ms: i64,
}

impl Ticket {
    fn matches(&self, params: &Value) -> bool {
        params["turnId"] == self.turn && params["errorId"] == self.error
    }

    fn annotate(&self, turn: &mut Value) {
        turn["connectionRetry"] = json!({
            "errorId": self.error, "attempt": self.attempt, "retryAtMs": self.retry_at_ms
        });
    }
}

impl Retries {
    pub(super) async fn pending(&self) -> bool {
        self.0
            .lock()
            .await
            .values()
            .any(|p| !matches!(p, Phase::Running { .. }))
    }

    pub(super) async fn clear(&self) {
        self.0.lock().await.clear();
    }

    async fn started(&self, thread: &str, id: &str) -> Option<(RetryBudget, Option<Arc<Ticket>>)> {
        let mut states = self.0.lock().await;
        let budget = match states.get(thread) {
            Some(Phase::Running { turn, .. }) if turn == id => return None,
            Some(Phase::Waiting(ticket) | Phase::Starting(ticket)) if ticket.turn == id => {
                return None
            }
            // The engine may announce the new turn before acknowledging turn/start.
            Some(Phase::Starting(ticket)) => ticket.budget.clone(),
            _ => RetryBudget::default(),
        };
        let old = states.insert(
            thread.into(),
            Phase::Running {
                turn: id.into(),
                budget: budget.clone(),
            },
        );
        let previous = match old {
            Some(Phase::Waiting(ticket) | Phase::Starting(ticket)) => Some(ticket),
            _ => None,
        };
        Some((budget, previous))
    }

    async fn finished(&self, thread: &str, turn: &mut Value) -> Option<(Arc<Ticket>, Duration)> {
        let mut states = self.0.lock().await;
        let id = turn["id"].as_str()?;
        match states.get(thread)? {
            Phase::Running { turn, .. } if turn == id => {}
            Phase::Running { .. } => return None,
            Phase::Waiting(ticket) | Phase::Starting(ticket) => {
                // A duplicate completion must not send a failure alert or reset the deadline.
                if ticket.turn == id
                    && turn["status"] == "failed"
                    && turn["error"]["eventId"] == ticket.error
                {
                    ticket.annotate(turn);
                }
                return None;
            }
        }
        let Phase::Running { budget, .. } = states.remove(thread)? else {
            return None;
        };
        if turn["status"] != "failed" || !interruption(&turn["error"]) {
            return None;
        }
        let error = turn["error"]["eventId"].as_str()?.to_owned();
        let (attempt, delay) = budget.reserve()?;
        let ticket = Arc::new(Ticket {
            thread: thread.into(),
            turn: id.into(),
            error,
            budget,
            attempt,
            retry_at_ms: chrono::Utc::now().timestamp_millis() + delay.as_millis() as i64,
        });
        ticket.annotate(turn);
        states.insert(thread.into(), Phase::Waiting(ticket.clone()));
        Some((ticket, delay))
    }

    async fn waiting(&self, ticket: &Arc<Ticket>) -> bool {
        matches!(self.0.lock().await.get(&ticket.thread), Some(Phase::Waiting(t)) if Arc::ptr_eq(t, ticket))
    }

    async fn claim(&self, ticket: &Arc<Ticket>) -> bool {
        let mut states = self.0.lock().await;
        let Some(phase) = states.get_mut(&ticket.thread) else {
            return false;
        };
        if !matches!(phase, Phase::Waiting(t) if Arc::ptr_eq(t, ticket)) {
            return false;
        }
        *phase = Phase::Starting(ticket.clone());
        true
    }
}

/// Match the proxy envelope itself. A provider's prose, an HTTP status alone,
/// translated text and ordinary Codex "Reconnecting..." messages cannot opt in.
fn interruption(error: &Value) -> bool {
    ["message", "additionalDetails"]
        .into_iter()
        .filter_map(|field| error[field].as_str())
        .filter(|text| text.contains("client.proxyWebSocket.interrupted"))
        .filter_map(|text| text.get(text.find('{')?..=text.rfind('}')?))
        .filter_map(|raw| serde_json::from_str::<Value>(raw).ok())
        .any(|body| {
            body["type"] == "error"
                && body["status"] == 400
                && body["error"]["code"] == "upstream_disconnected"
                && body["error"]["message"] == "client.proxyWebSocket.interrupted"
        })
}

impl Client {
    pub(super) async fn observe_connection_retry(self: &Arc<Self>, event: &mut GuiEvent) {
        if event.id.is_some() || !self.events_enabled.load(Ordering::Acquire) {
            return;
        }
        let Some(thread) = event.params["threadId"]
            .as_str()
            .filter(|id| !id.is_empty())
        else {
            return;
        };
        match event.method.as_str() {
            "turn/started" => {
                let Some(id) = event.params["turn"]["id"]
                    .as_str()
                    .filter(|id| !id.is_empty())
                else {
                    return;
                };
                if let Some((budget, previous)) = self.connection_retries.started(thread, id).await
                {
                    self.app
                        .state::<GuiState>()
                        .proxy
                        .retry_budgets
                        .bind(thread, id, &budget);
                    if let Some(ticket) = previous {
                        self.clear_connection_notice(&ticket);
                    }
                }
            }
            "turn/completed" => {
                let thread = thread.to_owned();
                let turn = &mut event.params["turn"];
                // Some CLI versions put the error only on the preceding non-retrying event.
                if turn["status"] == "failed" && turn["error"].is_null() {
                    self.error_history_record(&thread, |live| {
                        if let Some(last) = live
                            .filter(|last| last["id"] == turn["id"] && interruption(&last["error"]))
                        {
                            turn["error"] = last["error"].clone();
                        }
                    });
                }
                if let Some((ticket, delay)) = self.connection_retries.finished(&thread, turn).await
                {
                    self.schedule_connection_retry(ticket, delay);
                }
            }
            "thread/archived" | "thread/deleted" => self.cancel_connection_retry(thread).await,
            _ => {}
        }
    }

    fn schedule_connection_retry(self: &Arc<Self>, ticket: Arc<Ticket>, delay: Duration) {
        let client = Arc::downgrade(self);
        let due = Instant::now() + delay;
        tokio::spawn(async move {
            sleep_until(due).await;
            let Some(client) = client
                .upgrade()
                .filter(|client| client.alive.load(Ordering::Acquire))
            else {
                return;
            };
            // Manual retries already hold a subscription. Never re-enter the read lock while
            // a tool is waiting for exclusive access to this conversation.
            let _subscription = client.idle_threads.protect(&ticket.thread).await;
            if client.try_connection_retry(ticket).await.is_err() {
                eprintln!("Agent Hub could not continue an interrupted conversation");
            }
        });
    }

    pub(super) async fn connection_retry_request(
        &self,
        method: &str,
        params: &Value,
    ) -> Option<Result<Value>> {
        let id = params["threadId"].as_str()?;
        let cancel = method == "gui/cancelConnectionRetry";
        if cancel || method == "gui/retryStream" {
            let ticket = match self.connection_retries.0.lock().await.get(id) {
                Some(Phase::Waiting(t)) if t.matches(params) => t.clone(),
                _ if cancel => return Some(Ok(false.into())),
                _ => return None,
            };
            return Some(if cancel {
                Ok(self.retire_connection_retry(&ticket, false).await.into())
            } else {
                self.try_connection_retry(ticket).await.map(Value::Bool)
            });
        }
        if method == "turn/steer" {
            // A live steer can itself produce the interruption. Only cancel an
            // already scheduled continuation for the exact target turn.
            let pending = match self.connection_retries.0.lock().await.get(id) {
                Some(Phase::Waiting(t)) if t.turn == params["expectedTurnId"] => Some(t.clone()),
                _ => None,
            };
            if let Some(ticket) = pending {
                self.retire_connection_retry(&ticket, false).await;
            }
        }
        if matches!(
            method,
            "turn/start"
                | "turn/interrupt"
                | "thread/archive"
                | "thread/rollback"
                | "thread/revert"
                | "thread/goal/clear"
        ) || (method == "thread/goal/set" && params["status"] == "paused")
        {
            self.cancel_connection_retry(id).await;
        }
        None
    }

    pub(super) async fn cancel_connection_retry(&self, id: &str) {
        let removed = self.connection_retries.0.lock().await.remove(id);
        if let Some(Phase::Waiting(ticket) | Phase::Starting(ticket)) = removed {
            self.clear_connection_notice(&ticket);
        }
    }

    async fn retire_connection_retry(&self, ticket: &Arc<Ticket>, include_start: bool) -> bool {
        let mut states = self.connection_retries.0.lock().await;
        let current = match states.get(&ticket.thread) {
            Some(Phase::Waiting(t)) => t,
            Some(Phase::Starting(t)) if include_start => t,
            _ => return false,
        };
        if !Arc::ptr_eq(current, ticket) {
            return false;
        }
        states.remove(&ticket.thread);
        drop(states);
        self.clear_connection_notice(ticket);
        true
    }

    fn clear_connection_notice(&self, ticket: &Ticket) {
        self.publish_event(GuiEvent {
            id: None,
            method: "turn/connectionRetry/cleared".into(),
            params: json!({"threadId": ticket.thread, "turnId": ticket.turn, "errorId": ticket.error}),
        });
    }

    async fn try_connection_retry(&self, ticket: Arc<Ticket>) -> Result<bool> {
        if !self.connection_retries.waiting(&ticket).await {
            return Ok(false);
        }
        let id = &ticket.thread;
        let state = self.context_capacity.thread(id).await;
        let mut applied = state.applied.lock().await;
        if !self.connection_retries.waiting(&ticket).await {
            return Ok(false);
        }
        let result = self
            .continue_interruption(&ticket, &state, &mut applied)
            .await;
        if !matches!(result, Ok(true)) {
            self.retire_connection_retry(&ticket, true).await;
        }
        result
    }

    async fn continue_interruption(
        &self,
        ticket: &Arc<Ticket>,
        state: &super::context_capacity::ThreadCapacity,
        applied: &mut super::context_capacity::ThreadConfig,
    ) -> Result<bool> {
        let id = &ticket.thread;
        let stops = state.stops.load(Ordering::Acquire);
        let mut snapshot = self.context_snapshot(id).await?;
        if !eligible_thread(id, &snapshot) || !self.connection_retries.waiting(ticket).await {
            return Ok(false);
        }
        let params = continuation_params(id, &snapshot, state.last_start.lock().await.as_ref());
        self.refresh_thread_config(state, applied, &params).await?;
        // Read only the latest turn, even in conversations with very large tool outputs.
        history_access::resume(&mut snapshot, |method, p| self.request_raw(method, p)).await?;
        let last = &snapshot["thread"]["turns"][0];
        if last["id"] != ticket.turn
            || last["status"] != "failed"
            || !self.queues_empty(ticket).await?
        {
            return Ok(false);
        }
        if self.active_turns.lock().await.contains_key(id)
            || state.stops.load(Ordering::Acquire) != stops
            || !self.connection_retries.claim(ticket).await
        {
            return Ok(false);
        }
        // Never replay the original inputs or a command whose outcome is uncertain.
        self.request_raw("turn/start", params).await?;
        Ok(true)
    }

    async fn queues_empty(&self, ticket: &Ticket) -> Result<bool> {
        let id = &ticket.thread;
        let queue = self
            .request_raw("thread/queue/list", json!({"threadId": id}))
            .await?;
        Ok(queue["data"].as_array().is_some_and(Vec::is_empty)
            && queue["nextCursor"].is_null()
            && matches!(
                queue_store::has_pending(self.app.clone(), std::slice::from_ref(id)).await,
                Ok(false)
            ))
    }
}

fn eligible_thread(id: &str, snapshot: &Value) -> bool {
    let thread = &snapshot["thread"];
    matches!(idle_snapshot(id, snapshot), Ok(true))
        && thread["parentThreadId"].is_null()
        && thread["source"].get("subAgent").is_none()
        && thread["archived"] != true
}

#[cfg(test)]
mod tests;
