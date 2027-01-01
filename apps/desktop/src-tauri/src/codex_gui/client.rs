mod agent_projects;
mod capacity_retry;
mod completion_notifications;
mod computers;
mod connection_retry;
mod context_capacity;
mod context_usage;
mod conversation_awareness;
mod coze;
mod deletion;
mod idle_threads;
pub(in crate::codex_gui) use idle_threads::ToolTarget;
mod interrupt;
mod live_settings;
mod model_context;
mod plugin_refresh;
mod predictions;
#[cfg(all(test, windows))]
pub(super) mod reader_tests;
mod retry_schedule;
mod running_agents;
mod side_chat;
mod startup;
#[path = "title_service.rs"]
mod title_service;
mod turn_continuation;
mod turn_review;
mod workspace_activity;

use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc,
    },
};

use serde_json::{json, Value};
use tauri::AppHandle;
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    process::{Child, ChildStdin, ChildStdout},
    sync::{oneshot, Mutex},
    time::{timeout, Duration},
};

use super::{
    error::{GuiError, Result},
    protocol::{approval_response, ApprovalReply, GuiEvent},
    workspaces,
};

const REQUEST_TIMEOUT: Duration = Duration::from_secs(60);
// Allow both sixty-second discovery attempts plus proxy and CLI processing.
const MODEL_LIST_TIMEOUT: Duration = Duration::from_secs(130);
const MAX_CONCURRENT_TITLE_JOBS: usize = 2;
type Pending = HashMap<u64, oneshot::Sender<Result<Value>>>;

pub(super) struct Client {
    workspaces: Arc<super::workspace_activity::WorkspaceActivity>,
    title_jobs: Mutex<std::collections::HashSet<String>>,
    title_writes: Mutex<()>,
    title_slots: tokio::sync::Semaphore,
    prediction_slot: tokio::sync::Semaphore,
    pub(super) home: PathBuf,
    pub(super) projectless_root: PathBuf,
    writer: Mutex<ChildStdin>,
    process: Mutex<Child>,
    pending: Mutex<Pending>,
    approvals: Mutex<HashMap<String, GuiEvent>>,
    active_turns: Mutex<HashMap<String, String>>,
    side_chats: side_chat::SideChats,
    agent_cache: std::sync::Mutex<running_agents::Cache>,
    live_history: std::sync::Mutex<super::live_history::LiveHistory>,
    review_starts: Mutex<turn_review::PendingStarts>,
    reviews: turn_review::ReviewQueue,
    pub(super) recovery: Arc<super::recovery::Writer>,
    completion_notifications: Mutex<completion_notifications::CompletionNotifications>,
    context_capacity: context_capacity::ContextCapacity,
    context_usage: Mutex<context_usage::UsageCache>,
    retry_schedules: retry_schedule::Schedules,
    connection_retries: connection_retry::Retries,
    idle_threads: idle_threads::IdleThreads,
    plugin_revision: Mutex<Option<String>>,
    project_loads: tokio::sync::RwLock<()>,
    next_id: AtomicU64,
    pub(super) alive: AtomicBool,
    events_enabled: AtomicBool,
    notification_session: String,
    #[cfg(windows)]
    plugin_host: crate::windows_plugin_host::Host,
    pub(super) app: AppHandle,
}

impl Client {
    pub(super) fn activate(self: &Arc<Self>) {
        self.events_enabled.store(true, Ordering::Release);
        self.start_idle_cleanup();
    }

    async fn write(&self, value: Value) -> Result<()> {
        let mut message = serde_json::to_vec(&value).map_err(|_| GuiError::InvalidRequest)?;
        message.push(b'\n');
        let mut writer = self.writer.lock().await;
        timeout(REQUEST_TIMEOUT, writer.write_all(&message))
            .await
            .map_err(|_| GuiError::Timeout)?
            .map_err(|_| GuiError::Disconnected)
    }

    pub(super) async fn request(&self, method: &str, params: Value) -> Result<Value> {
        let _subscription = self.idle_threads.request_guard(method, &params).await;
        self.request_subscribed(method, params, None).await
    }

    async fn request_subscribed(
        &self,
        method: &str,
        params: Value,
        target: Option<&ToolTarget<'_>>,
    ) -> Result<Value> {
        let changed_thread = matches!(method, "thread/rollback" | "thread/revert")
            .then(|| params["threadId"].clone());
        let project_thread = match method {
            "thread/turns/list" | "thread/read" | "thread/resume" => {
                params["threadId"].as_str().map(str::to_owned)
            }
            _ => None,
        };
        let mut result = self.request_internal(method, params, target).await?;
        if project_thread.is_some() || matches!(method, "thread/fork" | "thread/rollback") {
            super::agent_projects::display_changes(
                &self.projectless_root,
                project_thread.as_deref(),
                &mut result,
            );
        }
        self.restore_context_usage(method, &mut result).await;
        super::conversation_context::display(&mut result);
        if let Some(thread_id) = changed_thread {
            self.emit(GuiEvent {
                method: "thread/historyChanged".into(),
                params: json!({"threadId": thread_id}),
                id: None,
            })
            .await;
        }
        Ok(result)
    }

    async fn request_internal(
        &self,
        method: &str,
        mut params: Value,
        target: Option<&ToolTarget<'_>>,
    ) -> Result<Value> {
        if let Some(result) = self.connection_retry_request(method, &params).await {
            return result;
        }
        if method == "thread/name/set" {
            let _guard = self.title_writes.lock().await;
            return self.request_raw(method, params).await;
        }
        super::home::scope_thread_request(method, &mut params);
        if method == "thread/goal/set" && params["status"] == "paused" {
            if let Some(thread) = params["threadId"].as_str() {
                if self.forget_recovery_thread(thread).await.is_err() {
                    eprintln!("Codex GUI could not clear a paused task recovery record");
                }
            }
        }
        if matches!(method, "gui/retryCapacity" | "gui/retryStream") {
            return self
                .retry_capacity(&params, crate::local_proxy::gui_capacity_retry::deadline)
                .await;
        }
        if method == "turn/interrupt" {
            return self.interrupt_with_context(params).await;
        }
        if matches!(method, "turn/start" | "turn/steer") {
            self.prepare_conversation_context(&mut params).await?;
        }
        if method == "turn/start"
            && !params["threadId"]
                .as_str()
                .is_some_and(|id| super::agent_projects::bound(&self.projectless_root, id))
        {
            self.refresh_plugins().await?;
        }
        if matches!(method, "thread/start" | "thread/fork") {
            return self.start_with_context(method, params).await;
        }
        if matches!(method, "thread/resume" | "turn/start") {
            return self.request_with_context(method, params, target).await;
        }
        self.request_raw(method, params).await
    }

    async fn request_raw(&self, method: &str, params: Value) -> Result<Value> {
        self.project_request(method, params).await
    }

    async fn exchange(
        &self,
        method: &str,
        params: Value,
        workspace: Option<super::workspace_activity::WorkspaceKey>,
    ) -> Result<Value> {
        if !self.alive.load(Ordering::Acquire) {
            return Err(GuiError::Disconnected);
        }
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        self.reserve_workspace(
            super::workspace_activity::WorkspaceRequest {
                id,
                method,
                params: &params,
            },
            workspace,
        )
        .await?;
        if method == "turn/start"
            && !self.side_chats.contains(&params).await
            && !params["threadId"]
                .as_str()
                .is_some_and(|thread| super::agent_projects::bound(&self.projectless_root, thread))
        {
            self.begin_review(id, &params).await;
        }
        let (sender, receiver) = oneshot::channel();
        {
            let mut pending = self.pending.lock().await;
            pending.retain(|_, sender| !sender.is_closed());
            pending.insert(id, sender);
        }
        let steer =
            crate::local_proxy::gui_runtime::PendingSteer::capture(&self.app, method, &params);
        if let Err(error) = self
            .write(json!({"id": id, "method": method, "params": params}))
            .await
        {
            self.pending.lock().await.remove(&id);
            self.review_starts.lock().await.remove(&id);
            return Err(error);
        }
        let deadline = if method == "model/list" {
            MODEL_LIST_TIMEOUT
        } else {
            REQUEST_TIMEOUT
        };
        let result = timeout(deadline, receiver).await;
        self.pending.lock().await.remove(&id);
        let result = result
            .map_err(|_| GuiError::Timeout)?
            .map_err(|_| GuiError::Disconnected)??;
        if let Some(steer) = steer {
            steer.accepted(&result);
        }
        self.idle_threads.response(method, &params, &result).await;
        self.context_capacity
            .response(method, &params, &result)
            .await;
        Ok(result)
    }

    async fn read(self: Arc<Self>, stdout: ChildStdout) {
        let mut lines = BufReader::new(stdout).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            match serde_json::from_str::<Value>(&line) {
                Ok(value) => self.dispatch(value).await,
                Err(_) => eprintln!("Codex GUI ignored an invalid protocol message"),
            }
        }
        self.disconnect(true).await;
    }

    async fn dispatch(self: &Arc<Self>, value: Value) {
        if let Some(method) = value["method"].as_str() {
            // Legacy codex/event messages duplicate v2 events and can contain raw internal data.
            if method.starts_with("codex/event/") {
                return;
            }
            self.workspaces
                .event(&self.notification_session, method, &value["params"])
                .await;
            self.idle_threads.event(method, &value["params"]).await;
            self.context_capacity.event(method, &value["params"]).await;
            let mut event = GuiEvent {
                method: method.to_owned(),
                params: value["params"].clone(),
                id: value.get("id").cloned(),
            };
            if self.route_side_chat(&event).await {
                return;
            }
            self.recovery.event(method, &value["params"]);
            capacity_retry::attach_deadline(&mut event);
            if method == "error" {
                self.retry_schedules.attach(&mut event.params).await;
            }
            if event.id.is_none()
                && (method == "error"
                    || (method == "turn/completed" && event.params["turn"]["error"].is_object()))
            {
                self.record_request_error(&mut event).await;
            }
            crate::local_proxy::gui_image_errors::annotate_event(
                &self.app,
                method,
                &mut event.params,
            );
            let project_event = matches!(
                method,
                "item/completed" | "turn/started" | "turn/completed" | "turn/diff/updated"
            ) && event.params["threadId"]
                .as_str()
                .is_some_and(|id| super::agent_projects::bound(&self.projectless_root, id));
            let submit_review = if project_event {
                super::agent_projects::changes::show(&mut event.params);
                None
            } else {
                self.prepare_review(&event).await
            };
            workspaces::hide_project_paths(&mut event.params, &self.projectless_root);
            if matches!(method, "turn/started" | "turn/completed") {
                self.track_live_turn(&event).await;
            }
            if method == "turn/completed" {
                super::agent_projects::completed(&self.notification_session, &event.params);
                self.notify_completion(&event).await;
                if let Some(id) = event.params["turn"]["id"].as_str() {
                    self.approvals
                        .lock()
                        .await
                        .retain(|_, approval| approval.params["turnId"] != id);
                }
                super::releases::updates::announcements::turn_completed(&self.app);
            }
            self.observe_connection_retry(&mut event).await;
            super::push_notifications::identify(&mut event, &self.notification_session);
            if let Some(id) = &event.id {
                if !matches!(
                    method,
                    "item/commandExecution/requestApproval"
                        | "item/fileChange/requestApproval"
                        | "item/tool/requestUserInput"
                        | "item/permissions/requestApproval"
                ) && !super::mcp_approval::supported(&event)
                {
                    if self
                        .write(json!({"id": id, "error": {"code": -32601,
                        "message": "This client does not support this request"}}))
                        .await
                        .is_err()
                    {
                        eprintln!("Codex GUI could not decline an unsupported request");
                    }
                    return;
                }
                self.approvals
                    .lock()
                    .await
                    .insert(id.to_string(), event.clone());
            }
            if method == "serverRequest/resolved" {
                self.approvals
                    .lock()
                    .await
                    .remove(&event.params["requestId"].to_string());
            }
            self.emit(event).await;
            if let Some(submit) = submit_review {
                submit();
            }
        } else if let Some(id) = value["id"].as_u64() {
            self.bind_review(id, &value["result"]).await;
            self.workspaces
                .response(
                    &self.notification_session,
                    id,
                    value.get("result").filter(|_| value.get("error").is_none()),
                )
                .await;
            if let Some(sender) = self.pending.lock().await.remove(&id) {
                let result = if value.get("error").is_some() {
                    Err(GuiError::from_rpc(&value["error"]))
                } else {
                    Ok(value["result"].clone())
                };
                // A timed-out caller can drop its receiver before the response arrives.
                let _ = sender.send(result);
            }
        }
    }

    pub(super) async fn respond(&self, reply: ApprovalReply) -> Result<()> {
        let key = reply.id.to_string();
        let event = self
            .approvals
            .lock()
            .await
            .get(&key)
            .cloned()
            .ok_or(GuiError::InvalidRequest)?;
        let result = approval_response(&event, reply)?;
        self.write(json!({"id": event.id, "result": result}))
            .await?;
        self.approvals.lock().await.remove(&key);
        self.emit(GuiEvent {
            method: "serverRequest/resolved".into(),
            params: json!({"requestId": event.id}),
            id: None,
        })
        .await;
        Ok(())
    }

    pub(super) async fn pending_approvals(&self) -> Vec<GuiEvent> {
        self.approvals.lock().await.values().cloned().collect()
    }

    pub(super) async fn is_running(&self) -> bool {
        self.reviews.busy()
            || !self.active_turns.lock().await.is_empty()
            || self.connection_retries.pending().await
            || !self.pending.lock().await.is_empty()
    }

    pub(super) async fn emit(&self, event: GuiEvent) {
        if context_usage::tracks(&event) {
            self.emit_context_usage(event).await;
        } else {
            self.publish_event(event);
        }
    }

    fn publish_event(&self, mut event: GuiEvent) {
        if !self.events_enabled.load(Ordering::Acquire) {
            return;
        }
        super::push_notifications::receive(&self.app, &event, &self.notification_session);
        super::conversation_context::display(&mut event.params);
        self.observe_live_event(&event);
        super::web::publish(&self.app, "codex-gui-event", event);
    }

    fn observe_live_event(&self, event: &GuiEvent) {
        match self.live_history.lock() {
            Ok(mut history) => history.receive(event),
            Err(_) => eprintln!("Codex GUI live history is unavailable"),
        }
        if event.id.is_none() {
            crate::gui_tool_watch::tool_event(&self.app, &event.method, &event.params);
        }
    }

    pub(super) fn merge_live_history(&self, data: &mut Value) {
        match self.live_history.lock() {
            Ok(history) => history.merge(data),
            Err(_) => eprintln!("Codex GUI live history is unavailable"),
        }
        crate::local_proxy::gui_image_errors::annotate_history(&self.app, data);
    }

    pub(super) fn error_history_record<T>(
        &self,
        thread: &str,
        record: impl FnOnce(Option<&Value>) -> T,
    ) -> T {
        let history = self
            .live_history
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        record(history.turn(thread))
    }

    pub(super) fn live_item(
        &self,
        thread_id: &str,
        turn_id: &str,
        item_id: &str,
    ) -> Result<Option<Value>> {
        self.live_history
            .lock()
            .map(|history| history.item(thread_id, turn_id, item_id))
            .map_err(|_| GuiError::Disconnected)
    }

    async fn disconnect(&self, notify: bool) {
        // EOF can follow an explicit stop; always retire any final buffered lifecycle events.
        if notify {
            self.workspaces.disconnect(&self.notification_session).await;
        }
        if !self.alive.swap(false, Ordering::AcqRel) {
            return;
        }
        super::agent_projects::disconnected(&self.notification_session);
        self.connection_retries.clear().await;
        #[cfg(windows)]
        self.plugin_host.stop();
        for (_, sender) in self.pending.lock().await.drain() {
            // Callers may already have timed out.
            let _ = sender.send(Err(GuiError::Disconnected));
        }
        self.approvals.lock().await.clear();
        if notify {
            self.emit(GuiEvent {
                method: "connection/closed".into(),
                params: json!({}),
                id: None,
            })
            .await;
        }
    }

    pub(super) async fn stop(&self) {
        self.disconnect(false).await;
        if self.process.lock().await.kill().await.is_err() {
            eprintln!("Codex GUI process was already stopped");
        }
        self.workspaces.disconnect(&self.notification_session).await;
    }
}
