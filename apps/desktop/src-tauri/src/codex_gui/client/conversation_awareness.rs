use futures_util::future::join_all;
use serde_json::{json, Value};
use tokio::time::{timeout, Duration};

use super::Client;
use crate::codex_gui::{
    conversation_context as context,
    error::{GuiError, Result},
    workspaces,
};

const SNAPSHOT_TIMEOUT: Duration = Duration::from_secs(5);
const MAX_RUNNING_PAGE: usize = 50;

impl Client {
    /// Make host-driven sends visible to connected GUIs without changing their selected conversation.
    pub(in crate::codex_gui) async fn publish_tool_conversation(&self, response: &Value) {
        let Some(thread) = response.get("thread") else {
            return;
        };
        let mut params = json!({"thread":thread});
        workspaces::hide_project_paths(&mut params, &self.projectless_root);
        self.emit(super::GuiEvent {
            method: "thread/resumed".into(),
            params,
            id: None,
        })
        .await;
    }

    pub(super) async fn prepare_conversation_context(&self, params: &mut Value) -> Result<()> {
        let references = context::references(params)?;
        let mut snapshots = self.reference_snapshots(&references).await?;
        let preferences =
            tauri::async_runtime::spawn_blocking(crate::provider_browser::assistant::load)
                .await
                .map_err(|_| GuiError::ContextSettings)?
                .map_err(|_| GuiError::ContextSettings)?;
        snapshots.push(context::browser_preferences(preferences.response())?);
        context::append(params, snapshots)
    }

    /// Reading explicit mentions must not resume the source or attach unrelated browser settings.
    pub(in crate::codex_gui) async fn reference_snapshots(
        &self,
        references: &[String],
    ) -> Result<Vec<Value>> {
        let count = references.len();
        join_all(references.iter().map(|id| async move {
            let thread = self.reference_context(id).await?;
            context::reference(&thread, count)
        }))
        .await
        .into_iter()
        .collect()
    }

    /// Read activity only when requested; ordinary messages perform no running-thread lookups.
    pub(in crate::codex_gui) async fn running_conversations(
        &self,
        cursor: Option<String>,
    ) -> Result<Value> {
        let queried_at = chrono::Utc::now().to_rfc3339();
        let mut active: Vec<_> = self
            .active_turns
            .lock()
            .await
            .iter()
            .map(|(id, turn)| (id.clone(), turn.clone()))
            .collect();
        active.sort_by(|left, right| left.0.cmp(&right.0));
        let total = active.len();
        active.retain(|(id, _)| cursor.as_ref().is_none_or(|cursor| id > cursor));
        let more = active.len() > MAX_RUNNING_PAGE;
        active.truncate(MAX_RUNNING_PAGE);
        let next = more
            .then(|| active.last().map(|(id, _)| id.clone()))
            .flatten();
        let running = join_all(active.iter().map(|(id, turn)| async move {
            // A just-created running thread may not have persisted history yet; its ID remains useful.
            let thread = self.context_thread(id).await.unwrap_or(Value::Null);
            let mut summary = context::summary(id, &thread);
            summary["threadId"] = json!(id);
            summary["turnId"] = json!(turn);
            summary
        }))
        .await;
        Ok(
            json!({"conversations": running, "total":total, "nextCursor":next,
            "queriedAt":queried_at}),
        )
    }

    pub(super) async fn recent_context(&self, id: &str, limit: usize) -> Result<Value> {
        crate::codex_gui::history_access::recent(id, limit, |method, params| {
            self.request_raw(method, params)
        })
        .await
    }

    async fn reference_context(&self, id: &str) -> Result<Value> {
        let mut response = timeout(SNAPSHOT_TIMEOUT, self.recent_context(id, 12))
            .await
            .map_err(|_| GuiError::Timeout)??;
        workspaces::hide_project_paths(&mut response, &self.projectless_root);
        Ok(response["thread"].take())
    }

    async fn context_thread(&self, id: &str) -> Result<Value> {
        let mut response = timeout(
            SNAPSHOT_TIMEOUT,
            self.request_raw(
                "thread/read",
                json!({"threadId": id, "includeTurns": false}),
            ),
        )
        .await
        .map_err(|_| GuiError::Timeout)??;
        workspaces::hide_project_paths(&mut response, &self.projectless_root);
        if response["thread"]["id"] != id {
            return Err(GuiError::ConversationReference);
        }
        Ok(response["thread"].take())
    }
}
