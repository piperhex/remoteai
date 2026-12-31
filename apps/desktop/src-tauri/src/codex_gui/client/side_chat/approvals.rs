//! Side approvals belong to one attached thread and never enter the main approval inbox.
use super::{attached_event, Client, GuiError, GuiEvent, HashMap, Mutex, Result};
use crate::codex_gui::protocol::{approval_response, ApprovalReply};
use serde_json::{json, Value};

struct Pending {
    event: GuiEvent,
    replying: bool,
}

#[derive(Default)]
pub(super) struct SideApprovals {
    requests: Mutex<HashMap<String, Pending>>,
}

impl SideApprovals {
    pub(super) async fn receive(&self, event: &GuiEvent) -> bool {
        if !matches!(
            event.method.as_str(),
            "item/commandExecution/requestApproval"
                | "item/fileChange/requestApproval"
                | "item/permissions/requestApproval"
        ) || !event.params["threadId"].is_string()
        {
            return false;
        }
        let Some(id) = &event.id else { return false };
        self.requests
            .lock()
            .await
            .entry(id.to_string())
            .or_insert_with(|| Pending {
                event: event.clone(),
                replying: false,
            });
        true
    }

    pub(super) async fn pending(&self, child: &str) -> Vec<GuiEvent> {
        self.requests
            .lock()
            .await
            .values()
            .filter(|request| request.event.params["threadId"] == child)
            .map(|request| request.event.clone())
            .collect()
    }

    pub(super) async fn clear(&self, child: &str, turn: Option<&str>) {
        self.requests.lock().await.retain(|_, request| {
            let event = &request.event;
            event.params["threadId"] != child
                || turn.is_some_and(|turn| {
                    event.params["turnId"].as_str().is_some_and(|id| id != turn)
                })
        });
    }

    // Reserve the request before writing, without holding the queue lock across IPC.
    async fn begin_reply(&self, child: &str, reply: ApprovalReply) -> Result<Value> {
        let key = reply.id.to_string();
        let mut requests = self.requests.lock().await;
        let request = requests
            .get_mut(&key)
            .filter(|request| !request.replying && request.event.params["threadId"] == child)
            .ok_or(GuiError::InvalidRequest)?;
        let result = approval_response(&request.event, reply)?;
        request.replying = true;
        Ok(result)
    }

    async fn finish_reply(&self, id: &Value, sent: bool) -> bool {
        let key = id.to_string();
        let mut requests = self.requests.lock().await;
        if sent {
            return requests.remove(&key).is_some();
        }
        // A failed write can be retried unless the turn has already ended.
        if let Some(request) = requests.get_mut(&key) {
            request.replying = false;
        }
        false
    }
}

fn resolved(child: &str, id: &Value) -> GuiEvent {
    GuiEvent {
        id: None,
        method: "serverRequest/resolved".into(),
        params: json!({"threadId":child,"requestId":id}),
    }
}

impl Client {
    pub(super) async fn respond_side_chat(
        &self,
        parent: &str,
        child: &str,
        reply: ApprovalReply,
    ) -> Result<()> {
        let id = reply.id.clone();
        let queue = &self.side_chats.approvals;
        let result = queue.begin_reply(child, reply).await?;
        let sent = self.write(json!({"id":id,"result":result})).await;
        if queue.finish_reply(&id, sent.is_ok()).await {
            self.emit(attached_event(parent, &resolved(child, &id)))
                .await;
        }
        sent
    }

    /// Codex may resolve a request on interruption without including a thread ID.
    pub(super) async fn resolve_side_approval(&self, params: &Value) -> bool {
        let id = &params["requestId"];
        let pending = self
            .side_chats
            .approvals
            .requests
            .lock()
            .await
            .remove(&id.to_string());
        let Some(Pending { event, .. }) = pending else {
            return false;
        };
        if let Some(parent) = self.side_chats.parent(&event.params).await {
            if let Some(child) = event.params["threadId"].as_str() {
                self.emit(attached_event(&parent, &resolved(child, id)))
                    .await;
            }
        }
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::codex_gui::protocol::Decision;

    fn request(id: i32) -> GuiEvent {
        GuiEvent {
            id: Some(json!(id)),
            method: "item/commandExecution/requestApproval".into(),
            params: json!({"threadId":"side","turnId":"turn","command":"echo test",
                "availableDecisions":["accept","decline"]}),
        }
    }

    #[tokio::test]
    async fn pending_approvals_are_scoped_and_answered_once() {
        let queue = SideApprovals::default();
        let event = request(1);
        assert!(queue.receive(&event).await);
        let reply = |decision| ApprovalReply {
            id: json!(1),
            decision: Some(decision),
            answers: None,
        };
        assert!(queue.pending("main").await.is_empty());
        assert!(queue
            .begin_reply("sibling", reply(Decision::Accept))
            .await
            .is_err());
        assert!(queue
            .begin_reply("side", reply(Decision::Cancel))
            .await
            .is_err());
        assert_eq!(queue.pending("side").await.len(), 1);
        assert_eq!(
            queue
                .begin_reply("side", reply(Decision::Accept))
                .await
                .unwrap(),
            json!({"decision":"accept"})
        );
        assert!(queue
            .begin_reply("side", reply(Decision::Accept))
            .await
            .is_err());
        assert!(!queue.finish_reply(&json!(1), false).await);
        assert!(queue
            .begin_reply("side", reply(Decision::Decline))
            .await
            .is_ok());
        assert!(queue.finish_reply(&json!(1), true).await);
        assert!(queue.pending("side").await.is_empty());
        let outer = attached_event("main", &event);
        assert!(outer.id.is_none());
        assert_eq!(outer.params["sideChat"]["id"], 1);
    }

    #[tokio::test]
    async fn clears_finished_turns_and_rejects_other_interactive_requests() {
        let queue = SideApprovals::default();
        assert!(
            !queue
                .receive(&GuiEvent {
                    method: "item/tool/requestUserInput".into(),
                    ..request(2)
                })
                .await
        );
        assert!(queue.receive(&request(3)).await);
        queue.clear("other", None).await;
        queue.clear("side", Some("old")).await;
        assert_eq!(queue.pending("side").await.len(), 1);
        queue.clear("side", Some("turn")).await;
        assert!(queue.pending("side").await.is_empty());
    }
}
