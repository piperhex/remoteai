//! Route attached Codex threads through their parent view without selecting a second main thread.
mod approvals;

use super::{Client, GuiError, GuiEvent, HashMap, Mutex, Result};
use crate::codex_gui::{
    agent_projects,
    protocol::{directory, ApprovalReply, GuiResponse},
    side_chat::{self, Action, Request, Tools},
};
use serde_json::{json, Value};

#[derive(Default)]
pub(super) struct SideChats {
    parents: Mutex<HashMap<String, String>>,
    approvals: approvals::SideApprovals,
}

impl SideChats {
    async fn parent(&self, params: &Value) -> Option<String> {
        let id = params["threadId"]
            .as_str()
            .or_else(|| params["thread"]["id"].as_str())?;
        let mut parents = self.parents.lock().await;
        if let Some(parent) = params["thread"]["attachedToThreadId"].as_str() {
            parents.insert(id.to_owned(), parent.to_owned());
        }
        parents.get(id).cloned()
    }

    pub(super) async fn contains(&self, params: &Value) -> bool {
        self.parent(params).await.is_some()
    }

    async fn register(&self, parent: &str, child: &str, thread: &Value) -> Result<()> {
        if thread["id"] != child || !side_chat::belongs_to(thread, parent) {
            return Err(GuiError::InvalidRequest);
        }
        self.parents
            .lock()
            .await
            .insert(child.to_owned(), parent.to_owned());
        Ok(())
    }
}

impl Client {
    pub(in crate::codex_gui) async fn side_chat(&self, request: Request) -> Result<GuiResponse> {
        request.validate()?;
        let parent = &request.thread_id;
        let metadata = if let Some(child) = request.action.child() {
            let thread = self.side_metadata(child).await?;
            self.side_chats.register(parent, child, &thread).await?;
            thread
        } else {
            let thread = self.side_metadata(parent).await?;
            if !side_chat::supported(&thread, parent) {
                return Ok(GuiResponse {
                    data: json!({"supported":false}),
                });
            }
            thread
        };
        let data = match request.action {
            Action::List { cursor } => {
                let page = self
                    .request("thread/list", side_chat::list_params(parent, cursor))
                    .await?;
                side_chat::list_page(parent, &page)?
            }
            Action::Create { model, cwd, tools } => {
                self.create_side_chat(&metadata, model, cwd, tools).await?
            }
            Action::Read { side_id, cursor } => self.read_side_chat(&side_id, cursor).await?,
            Action::Send(mut prompt) => {
                // A different project's computer must never be substituted with the agent's filesystem.
                prompt.tools.local_tools &=
                    !agent_projects::bound(&self.projectless_root, &prompt.side_id);
                let tools = prompt.tools;
                let params =
                    tauri::async_runtime::spawn_blocking(move || side_chat::turn_params(prompt))
                        .await
                        .map_err(|_| GuiError::InvalidRequest)??;
                self.ask_side_chat(&metadata, params, tools).await?
            }
            Action::Respond {
                side_id,
                request_id,
                decision,
            } => {
                let reply = ApprovalReply {
                    id: request_id,
                    decision: Some(decision),
                    answers: None,
                };
                self.respond_side_chat(parent, &side_id, reply).await?;
                json!({})
            }
            Action::Interrupt { side_id, turn_id } => {
                self.interrupt_exact(&side_id, &turn_id).await?;
                json!({})
            }
        };
        Ok(GuiResponse { data })
    }

    async fn side_metadata(&self, id: &str) -> Result<Value> {
        let mut response = self
            .request("thread/read", json!({"threadId":id, "includeTurns":false}))
            .await?;
        Ok(response["thread"].take())
    }

    async fn disable_side_servers(&self, params: &mut Value, thread: &Value) -> Result<()> {
        let id = params["threadId"]
            .as_str()
            .ok_or(GuiError::InvalidRequest)?;
        if agent_projects::bound(&self.projectless_root, id) {
            // Bound projects read their effective settings after validating the isolated directory.
            return Ok(());
        }
        let cwd = params["cwd"].as_str().or_else(|| thread["cwd"].as_str());
        let effective = self
            .request_raw("config/read", json!({"includeLayers":false,"cwd":cwd}))
            .await?;
        side_chat::disable_servers(params, &effective)
    }

    async fn create_side_chat(
        &self,
        thread: &Value,
        model: Option<String>,
        cwd: Option<String>,
        mut tools: Tools,
    ) -> Result<Value> {
        let parent = thread["id"].as_str().ok_or(GuiError::InvalidRequest)?;
        let cwd = cwd.filter(|path| {
            !path.trim().is_empty() && !agent_projects::bound(&self.projectless_root, parent)
        });
        if let Some(path) = cwd.clone() {
            tauri::async_runtime::spawn_blocking(move || directory(&path))
                .await
                .map_err(|_| GuiError::Directory)??;
        }
        tools.local_tools &= !agent_projects::bound(&self.projectless_root, parent);
        let mut params = side_chat::fork_params(parent, model.as_deref(), cwd, tools);
        self.disable_side_servers(&mut params, thread).await?;
        let response = self.request("thread/fork", params).await?;
        let thread = &response["thread"];
        let child = thread["id"].as_str().ok_or(GuiError::Rpc)?;
        self.side_chats.register(parent, child, thread).await?;
        Ok(json!({"supported":true, "id":child}))
    }

    async fn read_side_chat(&self, id: &str, cursor: Option<String>) -> Result<Value> {
        let latest = cursor.is_none();
        let mut page = self
            .request("thread/turns/list", side_chat::turns_params(id, cursor))
            .await?;
        let mut turns = page["data"].take();
        turns.as_array_mut().ok_or(GuiError::Rpc)?.reverse();
        let mut data = json!({"thread":{"id":id,"turns":turns},"nextCursor":page["nextCursor"]});
        if latest {
            self.merge_live_history(&mut data);
            data["approvals"] = json!(self.side_chats.approvals.pending(id).await);
        }
        if let Some(turns) = data["thread"]["turns"].as_array_mut() {
            for turn in turns {
                side_chat::visible_turn(turn, id);
            }
        }
        Ok(data)
    }

    async fn ask_side_chat(&self, thread: &Value, params: Value, tools: Tools) -> Result<Value> {
        let id = params["threadId"]
            .as_str()
            .ok_or(GuiError::InvalidRequest)?
            .to_owned();
        let _subscription = self.idle_threads.protect(&id).await;
        let capacity = self.context_capacity.thread(&id).await;
        // Serialize the last status check and start across simultaneous remote and local sends.
        let applied = capacity.applied.lock().await;
        if self.active_turn_id(&id).await.is_some() {
            return Err(GuiError::Busy);
        }
        let mut resume = side_chat::thread_params(&id, params["model"].as_str(), tools);
        crate::codex_gui::home::scope_thread_request("thread/resume", &mut resume);
        applied.apply(&mut resume);
        self.disable_side_servers(&mut resume, thread).await?;
        let snapshot = self.request_raw("thread/resume", resume).await?;
        if snapshot["thread"]["attachedToThreadId"] != thread["attachedToThreadId"] {
            return Err(GuiError::InvalidRequest);
        }
        if snapshot["thread"]["status"]["type"] == "active" {
            return Err(GuiError::Busy);
        }
        let title = thread["name"]
            .as_str()
            .is_none_or(str::is_empty)
            .then(|| side_chat::title(params["input"][0]["text"].as_str().unwrap_or_default()))
            .filter(|title| !title.is_empty());
        let mut result = self.request_raw("turn/start", params).await?;
        if let Some(name) = title {
            // A naming failure must not turn an accepted prompt into a retryable send.
            let _ = self
                .request_raw("thread/name/set", json!({"threadId":id, "name":name}))
                .await;
        }
        side_chat::visible_turn(&mut result["turn"], &id);
        Ok(result)
    }

    /// Consume side events before the inbox, recovery journal, reviews, and push notifications.
    pub(super) async fn route_side_chat(&self, event: &GuiEvent) -> bool {
        if event.method == "serverRequest/resolved"
            && self.resolve_side_approval(&event.params).await
        {
            return true;
        }
        let Some(parent) = self.side_chats.parent(&event.params).await else {
            return false;
        };
        if matches!(event.method.as_str(), "thread/archived" | "thread/deleted") {
            if let Some(child) = event.params["threadId"].as_str() {
                self.side_chats.parents.lock().await.remove(child);
                self.side_chats.approvals.clear(child, None).await;
            }
            return true;
        }
        if let Some(id) = &event.id {
            if self.side_chats.approvals.receive(event).await {
                self.emit(attached_event(&parent, event)).await;
                return true;
            }
            if self
                .write(json!({"id":id,"error":{"code":-32601,
                "message":"Interactive tools are unavailable in side chats"}}))
                .await
                .is_err()
            {
                eprintln!("Codex GUI could not decline a side chat tool request");
            }
            return true;
        }
        if matches!(event.method.as_str(), "turn/started" | "turn/completed") {
            self.track_live_turn(event).await;
        }
        if event.method == "turn/completed" {
            if let Some(id) = event.params["threadId"].as_str() {
                self.side_chats
                    .approvals
                    .clear(id, event.params["turn"]["id"].as_str())
                    .await;
            }
        }
        // Keep the original child IDs for the live cache and any open, item-scoped detail view.
        // Output deltas must never be broadcast through the parent's side-chat stream.
        if private_tool_update(&event.method) {
            self.observe_live_event(event);
        } else if let Some(notification) = side_notification(&parent, event) {
            self.observe_live_event(event);
            self.emit(notification).await;
        }
        true
    }
}

fn private_tool_update(method: &str) -> bool {
    matches!(
        method,
        "item/commandExecution/outputDelta"
            | "item/fileChange/outputDelta"
            | "item/mcpToolCall/progress"
    )
}

fn side_notification(parent: &str, event: &GuiEvent) -> Option<GuiEvent> {
    let child = event.params["threadId"].as_str()?;
    let turn_id = event.params["turnId"].as_str();
    let mut event = event.clone();
    match event.method.as_str() {
        "turn/started"
        | "turn/completed"
        | "item/agentMessage/delta"
        | "item/plan/delta"
        | "item/reasoning/summaryTextDelta"
        | "error" => {}
        "item/started" | "item/completed"
            if side_chat::visible_item(&mut event.params["item"], child, turn_id?) => {}
        _ => return None,
    }
    if let Some(turn) = event.params.get_mut("turn") {
        side_chat::visible_turn(turn, child);
    }
    Some(attached_event(parent, &event))
}

fn attached_event(parent: &str, event: &GuiEvent) -> GuiEvent {
    GuiEvent {
        method: "thread/sideChat".into(),
        params: json!({"threadId":parent, "sideChat":event}),
        id: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn live_commands_use_the_same_child_summary_as_history_and_keep_output_private() {
        let item = json!({"id":"cmd","type":"commandExecution","command":"git status",
            "status":"failed","exitCode":-1,"aggregatedOutput":"private"});
        let mut turn = json!({"id":"turn","items":[item]});
        let mut event = GuiEvent {
            method: "item/completed".into(),
            params: json!({"threadId":"child","turnId":"turn","item":item}),
            id: None,
        };
        let live = side_notification("parent", &event).unwrap();
        event.method = "turn/completed".into();
        event.params = json!({"threadId":"child","turn":turn});
        let completed = side_notification("parent", &event).unwrap();
        side_chat::visible_turn(&mut turn, "child");
        assert_eq!(live.params["sideChat"]["params"]["item"], turn["items"][0]);
        assert_eq!(completed.params["sideChat"]["params"]["turn"], turn);
        assert!(!live.params.to_string().contains("private"));
        assert!(!completed.params.to_string().contains("private"));
    }

    #[test]
    fn only_user_facing_text_deltas_are_routed_to_the_parent() {
        let mut event = GuiEvent {
            method: String::new(),
            params: json!({"threadId":"child","turnId":"turn","itemId":"i","delta":"text"}),
            id: None,
        };
        for method in [
            "item/agentMessage/delta",
            "item/plan/delta",
            "item/reasoning/summaryTextDelta",
        ] {
            event.method = method.into();
            assert!(side_notification("parent", &event).is_some());
        }
        for method in [
            "item/commandExecution/outputDelta",
            "item/fileChange/outputDelta",
            "item/mcpToolCall/progress",
            "item/reasoning/textDelta",
        ] {
            event.method = method.into();
            assert!(side_notification("parent", &event).is_none());
            assert_eq!(
                private_tool_update(method),
                method != "item/reasoning/textDelta"
            );
        }
    }

    #[tokio::test]
    async fn only_verified_children_route_to_their_own_parent() {
        let registry = SideChats::default();
        let thread = json!({"id":"child","attachedToThreadId":"parent"});
        assert!(registry.register("other", "child", &thread).await.is_err());
        assert!(registry.register("parent", "wrong", &thread).await.is_err());
        registry.register("parent", "child", &thread).await.unwrap();
        let params = json!({"threadId":"child","delta":"private"});
        assert_eq!(registry.parent(&params).await.as_deref(), Some("parent"));
        assert!(!registry.contains(&json!({"threadId":"parent"})).await);
        let event = GuiEvent {
            method: "item/agentMessage/delta".into(),
            params,
            id: None,
        };
        let routed = side_notification("parent", &event).unwrap();
        assert_eq!(routed.params["threadId"], "parent");
        assert_eq!(routed.params["sideChat"]["params"]["threadId"], "child");
        assert_eq!(routed.params["sideChat"]["params"]["delta"], "private");
        assert!(side_notification(
            "parent",
            &GuiEvent {
                method: "thread/started".into(),
                ..event
            }
        )
        .is_none());
    }
}
