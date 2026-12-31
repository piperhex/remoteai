//! Construct read-only operations explicitly. Raw input must never reach a generic GUI dispatcher.
use crate::codex_gui::{self, git};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::time::Duration;
use tauri::{AppHandle, Manager};

#[derive(Clone, Deserialize)]
#[serde(
    tag = "operation",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub(super) enum Read {
    ToolDetails {
        thread_id: String,
        turn_id: String,
        item_id: String,
    },
    GuiArchiveProgress {
        transfer_id: String,
        preparation_id: String,
    },
    GuiAndroidDisplayV1 {
        request: AndroidState,
    },
    GuiCliStatus {},
    UsageSummary {
        thread_id: Option<String>,
    },
    ConversationMetrics {
        thread_id: String,
    },
    RunningAgents {
        thread_ids: Vec<String>,
    },
    GuiGitSettings {},
    GuiGitHistory {
        cwd: String,
        #[serde(default)]
        skip: usize,
    },
    GuiGitRepository {
        cwd: String,
        #[serde(default)]
        include_children: bool,
    },
    GuiGitChanges {
        cwd: String,
    },
    GuiGitWorkspace {
        request: Workspace,
    },
    GuiTaskReview {
        cwd: String,
        action: Action,
    },
    GuiGitWorkflowV1 {
        tool: Tool,
        cwd: String,
        request: Workflow,
    },
}

#[derive(Clone, Deserialize)]
#[serde(tag = "action", rename_all = "lowercase", deny_unknown_fields)]
pub(super) enum AndroidState {
    State {},
}

#[derive(Clone, Deserialize)]
#[serde(
    tag = "operation",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub(super) enum Workspace {
    Status {
        cwd: String,
        #[serde(default)]
        include_worktrees: bool,
    },
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum Action {
    Snapshot,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum Tool {
    Checks,
    Sync,
}

#[derive(Clone, Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
pub(super) enum Workflow {
    Snapshot {},
    ProjectStatus { job: String },
}

pub(super) fn parse(input: &Value) -> Option<Read> {
    let read: Read = serde_json::from_value(input.clone()).ok()?;
    read.valid().then_some(read)
}

fn text(value: &str, limit: usize) -> bool {
    !value.trim().is_empty() && value.len() <= limit && !value.contains('\0')
}

fn value(data: impl Serialize) -> Result<Value, String> {
    serde_json::to_value(data).map_err(|_| super::CLOSED.to_owned())
}

impl Read {
    fn valid(&self) -> bool {
        match self {
            Self::ToolDetails {
                thread_id,
                turn_id,
                item_id,
            } => [thread_id, turn_id, item_id].iter().all(|id| {
                text(id, 200)
                    && !id
                        .chars()
                        .any(|c| c.is_control() || matches!(c, '/' | '\\'))
            }),
            Self::GuiArchiveProgress {
                transfer_id,
                preparation_id,
            } => {
                uuid::Uuid::parse_str(transfer_id).is_ok()
                    && uuid::Uuid::parse_str(preparation_id).is_ok()
            }
            Self::GuiGitSettings {} | Self::GuiCliStatus {} | Self::GuiAndroidDisplayV1 { .. } => {
                true
            }
            Self::ConversationMetrics { thread_id } => text(thread_id, 200),
            Self::UsageSummary { thread_id } => thread_id.as_ref().is_none_or(|id| text(id, 512)),
            Self::RunningAgents { thread_ids } => {
                thread_ids.len() <= 256 && thread_ids.iter().all(|id| text(id, 512))
            }
            Self::GuiGitHistory { skip, .. } if *skip != 0 => false,
            Self::GuiGitChanges { cwd }
            | Self::GuiGitRepository { cwd, .. }
            | Self::GuiGitHistory { cwd, .. }
            | Self::GuiGitWorkspace {
                request: Workspace::Status { cwd, .. },
            }
            | Self::GuiTaskReview { cwd, .. } => text(cwd, 4096),
            Self::GuiGitWorkflowV1 {
                tool: Tool::Checks,
                cwd,
                request: Workflow::Snapshot {},
            } => text(cwd, 4096),
            Self::GuiGitWorkflowV1 {
                tool: Tool::Sync,
                cwd,
                request: Workflow::ProjectStatus { job },
            } => {
                // Account login and connection tests can run before a project is selected.
                (cwd.is_empty() || text(cwd, 4096))
                    && uuid::Uuid::parse_str(job).is_ok_and(|id| {
                        id.get_version_num() == 4
                            && id.get_variant() == uuid::Variant::RFC4122
                            && id.to_string() == *job
                    })
            }
            Self::GuiGitWorkflowV1 { .. } => false,
        }
    }

    pub(super) fn period(&self, data: &Value) -> Duration {
        Duration::from_secs(match self {
            Self::GuiAndroidDisplayV1 { .. }
                if matches!(
                    data["adbInstall"].as_str(),
                    Some("downloading" | "installing")
                ) =>
            {
                1
            }
            Self::GuiCliStatus {} => 15,
            Self::GuiGitSettings {} | Self::ConversationMetrics { .. } => 2,
            Self::GuiGitWorkspace { .. } => 10,
            _ => 5,
        })
    }

    pub(super) async fn read(&self, app: &AppHandle) -> Result<Value, String> {
        match self {
            Self::ToolDetails {
                thread_id,
                turn_id,
                item_id,
            } => {
                let request = serde_json::from_value(json!({
                    "operation": "toolDetails", "threadId": thread_id, "turnId": turn_id, "itemId": item_id
                })).map_err(|_| super::CLOSED.to_owned())?;
                Ok(codex_gui::codex_gui_request(app.state(), request)
                    .await?
                    .data)
            }
            Self::GuiAndroidDisplayV1 {
                request: AndroidState::State {},
            } => value(
                crate::android_display::dispatch(
                    app.state::<remoteai_android_display::Manager>()
                        .inner()
                        .clone(),
                    remoteai_android_display::Request::State,
                    None,
                )
                .await?,
            ),
            Self::GuiCliStatus {} => {
                value(codex_gui::releases::codex_gui_cli_status(app.clone()).await?)
            }
            Self::UsageSummary { thread_id } => value(
                codex_gui::usage::codex_gui_usage_summary(app.clone(), thread_id.clone()).await?,
            ),
            Self::ConversationMetrics { thread_id } => value(
                crate::local_proxy::session_metrics::get_proxy_session_metrics(
                    app.clone(),
                    thread_id.clone(),
                )
                .await?,
            ),
            Self::RunningAgents { thread_ids } => {
                let request = serde_json::from_value(
                    json!({"operation":"runningAgents","threadIds":thread_ids}),
                )
                .map_err(|_| super::CLOSED.to_owned())?;
                let response = codex_gui::codex_gui_request(app.state(), request).await?;
                Ok(response.data)
            }
            Self::GuiGitWorkspace {
                request:
                    Workspace::Status {
                        cwd,
                        include_worktrees,
                    },
            } => {
                let request = git::GitRequest::Status {
                    cwd: cwd.clone(),
                    include_worktrees: *include_worktrees,
                    include_remote_branches: false,
                };
                value(git::codex_gui_git(app.clone(), app.state(), request).await?)
            }
            _ => {
                let request = self.git_request().ok_or(super::CLOSED)?;
                value(git::tool::codex_gui_git_tool(app.clone(), app.state(), request).await?)
            }
        }
    }

    fn git_request(&self) -> Option<git::tool::Request> {
        use git::tool::Request;
        match self {
            Self::GuiGitSettings {} => Some(Request::Settings { auto_message: None }),
            Self::GuiGitChanges { cwd } => Some(Request::Changes { cwd: cwd.clone() }),
            Self::GuiGitHistory { cwd, .. } => Some(Request::History {
                cwd: cwd.clone(),
                skip: 0,
            }),
            Self::GuiGitRepository {
                cwd,
                include_children,
            } => Some(Request::Repository {
                cwd: cwd.clone(),
                include_children: *include_children,
            }),
            Self::GuiTaskReview {
                cwd,
                action: Action::Snapshot,
            } => {
                serde_json::from_value(json!({"operation":"review","cwd":cwd,"action":"snapshot"}))
                    .ok()
            }
            Self::GuiGitWorkflowV1 {
                tool: Tool::Checks,
                cwd,
                request: Workflow::Snapshot {},
            } => serde_json::from_value(
                json!({"operation":"review","cwd":cwd,"action":"commitSnapshot"}),
            )
            .ok(),
            _ => None,
        }
    }
}
