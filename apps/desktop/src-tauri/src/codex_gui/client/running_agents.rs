//! A bounded, read-only view of the agents contributing to an active GUI turn.
//! Never resume a child thread or subscribe the renderer to its raw tool output.
mod history;
#[cfg(test)]
mod tests;

use super::Client;
use crate::codex_gui::{
    error::{GuiError, Result},
    protocol::{self, GuiResponse},
};
use crate::models::ProxySessionLatencySummary;
use serde::Serialize;
use serde_json::Value;
use std::{collections::HashMap, sync::Arc};

pub(super) use history::Cache;
const MAX_PARENTS: usize = 100;
const MAX_SUMMARY_CHARS: usize = 560;
const MAX_FILE_NAMES: usize = 4;

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
enum Status {
    #[default]
    PendingInit,
    Running,
    WaitingOnApproval,
    WaitingOnUserInput,
    Completed,
    Failed,
    Interrupted,
    Closed,
}

impl Status {
    fn from_turn(value: &str) -> Self {
        match value {
            "inProgress" | "running" => Self::Running,
            "completed" => Self::Completed,
            "failed" | "errored" => Self::Failed,
            "interrupted" => Self::Interrupted,
            "shutdown" | "notFound" => Self::Closed,
            _ => Self::PendingInit,
        }
    }
}

#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct Activity {
    tool_count: usize,
    file_count: usize,
    files: Vec<String>,
    message: Option<String>,
    active_tool: Option<String>,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct Agent {
    id: String,
    parent_id: String,
    root_turn_id: String,
    path: Option<String>,
    nickname: Option<String>,
    model: Option<String>,
    reasoning_effort: Option<String>,
    status: Status,
    elapsed_ms: Option<u64>,
    total_tokens: Option<u64>,
    activity: Option<Activity>,
    metrics: Option<ProxySessionLatencySummary>,
}

type Roots = HashMap<String, String>;

impl Client {
    pub(in crate::codex_gui) async fn running_agents(
        self: &Arc<Self>,
        thread_ids: Vec<String>,
    ) -> Result<GuiResponse> {
        validate(&thread_ids)?;
        let roots = {
            let active = self.active_turns.lock().await;
            thread_ids
                .into_iter()
                .filter_map(|id| {
                    let turn = active.get(&id)?.clone();
                    Some((id, turn))
                })
                .collect::<Roots>()
        };
        let client = Arc::clone(self);
        let mut agents = tauri::async_runtime::spawn_blocking(move || {
            let hints = client.agent_hints(&roots)?;
            let mut cache = client.agent_cache.lock().map_err(|_| GuiError::Rpc)?;
            history::snapshot(&client.home, &roots, hints, &mut cache).map_err(|_| GuiError::Rpc)
        })
        .await
        .map_err(|_| GuiError::Rpc)??;
        let active = self.active_turns.lock().await;
        agents.retain(|agent| active.get(&agent.parent_id) == Some(&agent.root_turn_id));
        drop(active);
        let requests = self.approvals.lock().await;
        apply_waits(&mut agents, requests.values());
        drop(requests);
        Ok(GuiResponse {
            data: serde_json::to_value(agents).map_err(|_| GuiError::Rpc)?,
        })
    }

    // The parent can announce a spawn before its child's first turn is on disk.
    fn agent_hints(&self, roots: &Roots) -> Result<Vec<Agent>> {
        let history = self.live_history.lock().map_err(|_| GuiError::Rpc)?;
        let mut result = Vec::new();
        for (id, turn) in roots {
            if let Some(live) = history.turn(id).filter(|live| live["id"] == *turn) {
                result.extend(hints(id, turn, &live["items"]));
            }
        }
        Ok(result)
    }
}

fn validate(ids: &[String]) -> Result<()> {
    if ids.len() > MAX_PARENTS {
        return Err(GuiError::InvalidRequest);
    }
    for id in ids {
        protocol::id(id)?;
    }
    Ok(())
}

fn apply_waits<'a>(agents: &mut [Agent], requests: impl Iterator<Item = &'a protocol::GuiEvent>) {
    for request in requests {
        let Some(id) = request.params["threadId"].as_str() else {
            continue;
        };
        if let Some(agent) = agents.iter_mut().find(|agent| {
            agent.id == id && matches!(agent.status, Status::PendingInit | Status::Running)
        }) {
            agent.status = if request.method == "item/tool/requestUserInput" {
                Status::WaitingOnUserInput
            } else {
                Status::WaitingOnApproval
            };
        }
    }
}

fn hints(parent: &str, turn: &str, items: &Value) -> Vec<Agent> {
    let mut result: Vec<Agent> = Vec::new();
    for item in items.as_array().into_iter().flatten() {
        if item["type"] != "subAgentActivity" {
            continue;
        }
        let Some(id) = item["agentThreadId"].as_str() else {
            continue;
        };
        if id == parent || protocol::id(id).is_err() {
            continue;
        }
        let status = match item["kind"].as_str() {
            Some("started") => Status::PendingInit,
            Some("completed") => Status::Completed,
            Some("interrupted") => Status::Interrupted,
            _ => continue,
        };
        if let Some(agent) = result.iter_mut().find(|agent| agent.id == id) {
            agent.status = status;
            continue;
        }
        result.push(Agent {
            id: id.into(),
            parent_id: parent.into(),
            root_turn_id: turn.into(),
            status,
            path: item["agentPath"].as_str().map(str::to_owned),
            model: item["model"].as_str().map(str::to_owned),
            reasoning_effort: item["reasoningEffort"].as_str().map(str::to_owned),
            ..Agent::default()
        });
    }
    result
}
