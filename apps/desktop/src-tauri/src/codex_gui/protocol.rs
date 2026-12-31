use std::{collections::HashMap, path::PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::error::{GuiError, Result};
use super::goals::{self, GoalStatus};
use super::model_settings::Effort;
use super::prompt::{
    batch_params, send_params, AttachmentInput, PromptInput, SkillInput, TurnOptions,
};

const PAGE_SIZE: u64 = 50;

#[derive(Debug, Deserialize)]
#[serde(
    tag = "operation",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(crate) enum GuiRequest {
    SideChat(super::side_chat::Request),
    DiscoveryDocument(super::discovery::Reply),
    RecoveryList,
    RecoveryDecide(super::recovery::Decision),
    ToolDetails(super::tool_details::Target),
    SavedTurnReview(super::turn_review::archive::Target),
    ProcessDetails(super::process_details::Target),
    RunningAgents {
        thread_ids: Vec<String>,
    },
    GroupMembersPage(super::group_members::Query),
    ProjectThreadIndex {
        archived: bool,
    },
    GroupThreadSummaries(super::group_members::summaries::Query),
    CozeCatalog,
    RemoteComputers,
    DownloadBrowse(super::downloads::Browse),
    DownloadOpen(super::downloads::Open),
    PreviewOpen(super::preview_download::Open),
    GenerateTitle(super::title_generation::TitleRequest),
    SuggestNextPrompt(super::prediction::PredictionRequest),
    FileOpen(super::file_stream::StreamOpen),
    FileRead(super::file_stream::StreamRead),
    FileClose(super::file_stream::StreamClose),
    FileManifest(super::file_stream::bulk::ManifestRead),
    VideoOpen(super::file_stream::StreamOpen),
    VideoRead(super::file_stream::StreamRead),
    VideoClose(super::file_stream::StreamClose),
    TextPreview {
        thread_id: String,
        path: String,
        max_bytes: Option<u64>,
    },
    ProjectFiles(super::project_files::ProjectFilesRequest),
    ProjectFileRead(super::project_editor::ReadRequest),
    ProjectFileBlame(super::project_editor::blame::Request),
    ProjectFileWrite(super::project_editor::WriteRequest),
    ProjectEntryAction(super::project_entries::Request),
    ProjectDirectories {
        directory: String,
        #[serde(default)]
        include_files: bool,
    },
    EditMessage(super::message_edit::EditRequest),
    DeleteMessage(super::message_edit::DeleteRequest),
    ImagePreview {
        thread_id: String,
        source: String,
        #[serde(default)]
        variant: super::image_thumbnail::ImageVariant,
        max_bytes: Option<u64>,
    },
    Models {
        cursor: Option<String>,
        cache_only: Option<bool>,
        discovery: Option<super::official_catalog::Query>,
    },
    Skills {
        cwd: Option<String>,
    },
    Plugins {
        cwd: Option<String>,
    },
    GoalGet {
        thread_id: String,
    },
    GoalSet {
        thread_id: String,
        objective: Option<String>,
        status: GoalStatus,
    },
    GoalClear {
        thread_id: String,
    },
    List {
        limit: Option<u64>,
        cursor: Option<String>,
        archived: bool,
        search: Option<String>,
    },
    Read {
        thread_id: String,
        window: Option<super::history_page::HistoryWindow>,
        #[serde(default)]
        include_tool_details: bool,
        #[serde(default)]
        paged_turn_reviews: bool,
    },
    Compact {
        thread_id: String,
    },
    Start {
        cwd: Option<String>,
        model: Option<String>,
        access: AccessMode,
    },
    Resume {
        thread_id: String,
        access: AccessMode,
        cwd: Option<String>,
        #[serde(default)]
        summary_only: bool,
        #[serde(default)]
        paged_turn_reviews: bool,
    },
    Fork {
        thread_id: String,
        turn_id: String,
        access: AccessMode,
        cwd: Option<String>,
    },
    Send {
        plan_mode: Option<bool>,
        #[serde(default)]
        transfer_mode: super::upload_policy::TransferMode,
        thread_id: String,
        access: Option<AccessMode>,
        text: String,
        images: Vec<String>,
        #[serde(default)]
        skills: Vec<SkillInput>,
        #[serde(default)]
        attachments: Vec<AttachmentInput>,
        model: Option<String>,
        effort: Option<Effort>,
        cwd: Option<String>,
    },
    Interrupt {
        thread_id: String,
        turn_id: String,
    },
    RetryStream {
        thread_id: String,
        turn_id: String,
        error_id: String,
        #[serde(default)]
        cancel: bool,
    },
    RetryCapacity {
        thread_id: String,
        turn_id: String,
        retry_at_ms: u64,
    },
    Steer {
        #[serde(default)]
        transfer_mode: super::upload_policy::TransferMode,
        thread_id: String,
        turn_id: String,
        text: String,
        images: Vec<String>,
        #[serde(default)]
        skills: Vec<SkillInput>,
        #[serde(default)]
        attachments: Vec<AttachmentInput>,
    },
    SendBatch {
        plan_mode: Option<bool>,
        thread_id: String,
        access: Option<AccessMode>,
        messages: Vec<PromptInput>,
        model: Option<String>,
        effort: Option<Effort>,
        cwd: Option<String>,
    },
    Rename {
        thread_id: String,
        name: String,
    },
    Archive {
        thread_id: String,
    },
    Unarchive {
        thread_id: String,
    },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
pub(crate) enum AccessMode {
    ReadOnly,
    WorkspaceWrite,
    DangerFullAccess,
}

#[derive(Serialize)]
pub(crate) struct GuiResponse {
    pub(crate) data: Value,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct GuiEvent {
    pub(crate) method: String,
    pub(crate) params: Value,
    pub(crate) id: Option<Value>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ApprovalReply {
    pub(crate) id: Value,
    pub(crate) decision: Option<Decision>,
    pub(crate) answers: Option<HashMap<String, Answer>>,
}

#[derive(Deserialize, Serialize)]
pub(crate) struct Answer {
    pub(crate) answers: Vec<String>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Decision {
    Accept,
    Decline,
    Cancel,
}

pub(super) fn directory(value: &str) -> Result<PathBuf> {
    let path = PathBuf::from(value);
    if !path.is_absolute() || !path.is_dir() {
        return Err(GuiError::Directory);
    }
    path.canonicalize().map_err(|_| GuiError::Directory)
}

pub(super) fn id(value: &str) -> Result<()> {
    if value.is_empty()
        || value.len() > 200
        || value
            .chars()
            .any(|c| c.is_control() || c == '/' || c == '\\')
    {
        return Err(GuiError::InvalidRequest);
    }
    Ok(())
}

pub(super) fn thread_params(thread_id: String) -> Result<Value> {
    id(&thread_id)?;
    Ok(json!({"threadId": thread_id}))
}

impl GuiRequest {
    // Only this closed set of methods is exposed to the WebView.
    pub(super) fn into_rpc(self) -> Result<(&'static str, Value)> {
        match self {
            Self::SideChat(_) => Err(GuiError::InvalidRequest),
            Self::DiscoveryDocument(_) | Self::RecoveryList | Self::RecoveryDecide(_) => {
                Err(GuiError::InvalidRequest)
            }
            Self::ToolDetails(_) | Self::SavedTurnReview(_) => Err(GuiError::InvalidRequest),
            Self::ProcessDetails(_) | Self::RunningAgents { .. } => Err(GuiError::InvalidRequest),
            Self::GroupMembersPage(_)
            | Self::GroupThreadSummaries(_)
            | Self::ProjectThreadIndex { .. } => Err(GuiError::InvalidRequest),
            Self::DownloadBrowse(_) | Self::DownloadOpen(_) | Self::PreviewOpen(_) => {
                Err(GuiError::InvalidRequest)
            }
            Self::GenerateTitle(_) => Err(GuiError::InvalidRequest),
            Self::SuggestNextPrompt(_) => Err(GuiError::InvalidRequest),
            Self::VideoOpen(_)
            | Self::VideoRead(_)
            | Self::VideoClose(_)
            | Self::FileOpen(_)
            | Self::FileRead(_)
            | Self::FileClose(_)
            | Self::FileManifest(_) => Err(GuiError::InvalidRequest),
            Self::ProjectFiles(_) => Err(GuiError::InvalidRequest),
            Self::ProjectFileRead(_)
            | Self::ProjectFileBlame(_)
            | Self::ProjectFileWrite(_)
            | Self::ProjectEntryAction(_) => Err(GuiError::InvalidRequest),
            Self::ProjectDirectories { .. } => Err(GuiError::InvalidRequest),
            Self::TextPreview { .. } => Err(GuiError::InvalidRequest),
            Self::EditMessage(_) | Self::DeleteMessage(_) => Err(GuiError::InvalidRequest),
            // Image previews are served locally, never forwarded as an app-server operation.
            Self::ImagePreview { .. } => Err(GuiError::InvalidRequest),
            Self::CozeCatalog | Self::RemoteComputers => Err(GuiError::InvalidRequest),
            Self::Plugins { cwd } => {
                if let Some(cwd) = &cwd {
                    directory(cwd)?;
                }
                Ok((
                    "plugin/installed",
                    json!({"cwds": cwd.into_iter().collect::<Vec<_>>()}),
                ))
            }
            Self::GoalGet { thread_id } => Ok(("thread/goal/get", thread_params(thread_id)?)),
            Self::GoalClear { thread_id } => Ok(("thread/goal/clear", thread_params(thread_id)?)),
            Self::GoalSet {
                thread_id,
                objective,
                status,
            } => goals::set_params(thread_id, objective, status),
            Self::Skills { cwd } => {
                if let Some(cwd) = &cwd {
                    directory(cwd)?;
                }
                Ok((
                    "skills/list",
                    json!({"cwds": cwd.into_iter().collect::<Vec<_>>(), "forceReload": true}),
                ))
            }
            Self::Models {
                cursor,
                cache_only,
                discovery,
            } => {
                if cache_only.unwrap_or(false) || discovery.is_some() {
                    return Err(GuiError::InvalidRequest);
                }
                Ok(("model/list", json!({"limit": PAGE_SIZE, "cursor": cursor})))
            }
            Self::List {
                limit,
                cursor,
                archived,
                search,
            } => Ok((
                "thread/list",
                json!({
                    "limit": limit.unwrap_or(PAGE_SIZE).max(1),
                    "cursor": cursor, "archived": archived, "searchTerm": search,
                    "sortKey": "updated_at", "modelProviders": []
                }),
            )),
            Self::Start { cwd, model, access } => {
                let cwd = cwd.ok_or(GuiError::Directory)?;
                directory(&cwd)?;
                let mut params = json!({"cwd": cwd, "model": model});
                access.apply_to_thread(&mut params);
                Ok(("thread/start", params))
            }
            Self::Resume {
                thread_id,
                access,
                cwd,
                ..
            } => {
                let mut params = thread_params(thread_id)?;
                if let Some(cwd) = cwd {
                    directory(&cwd)?;
                    params["cwd"] = json!(cwd);
                }
                access.apply_to_thread(&mut params);
                params["excludeTurns"] = json!(true);
                Ok(("thread/resume", params))
            }
            Self::Read { thread_id, .. } => {
                let mut params = thread_params(thread_id)?;
                params["includeTurns"] = json!(true);
                Ok(("thread/read", params))
            }
            Self::Fork {
                thread_id,
                turn_id,
                access,
                cwd,
            } => {
                id(&turn_id)?;
                let mut params = thread_params(thread_id)?;
                params["lastTurnId"] = json!(turn_id);
                // Forking opens a draft; an inherited goal must wait for the user's next message.
                params["deferGoalContinuation"] = json!(true);
                if let Some(cwd) = cwd {
                    directory(&cwd)?;
                    params["cwd"] = json!(cwd);
                }
                access.apply_to_thread(&mut params);
                Ok(("thread/fork", params))
            }
            Self::Send {
                plan_mode,
                transfer_mode,
                thread_id,
                access,
                text,
                images,
                skills,
                attachments,
                model,
                effort,
                cwd,
            } => send_params(
                thread_id,
                PromptInput {
                    transfer_mode,
                    text,
                    images,
                    skills,
                    attachments,
                },
                TurnOptions {
                    plan_mode,
                    model,
                    effort,
                    cwd,
                    access,
                },
            ),
            Self::RetryStream {
                thread_id,
                turn_id,
                error_id,
                cancel,
            } => {
                id(&turn_id)?;
                id(&error_id)?;
                let mut params = thread_params(thread_id)?;
                params["turnId"] = turn_id.into();
                params["errorId"] = error_id.into();
                let method = if cancel {
                    "gui/cancelConnectionRetry"
                } else {
                    "gui/retryStream"
                };
                Ok((method, params))
            }
            Self::RetryCapacity {
                thread_id,
                turn_id,
                retry_at_ms,
            } => {
                id(&turn_id)?;
                let mut params = thread_params(thread_id)?;
                params["turnId"] = turn_id.into();
                params["retryAtMs"] = retry_at_ms.into();
                Ok(("gui/retryCapacity", params))
            }
            Self::Interrupt { thread_id, turn_id } => {
                id(&turn_id)?;
                let mut params = thread_params(thread_id)?;
                params["turnId"] = json!(turn_id);
                Ok(("turn/interrupt", params))
            }
            Self::Steer {
                transfer_mode,
                thread_id,
                turn_id,
                text,
                images,
                skills,
                attachments,
            } => {
                id(&turn_id)?;
                let (_, mut params) = send_params(
                    thread_id,
                    PromptInput {
                        transfer_mode,
                        text,
                        images,
                        skills,
                        attachments,
                    },
                    TurnOptions {
                        plan_mode: None,
                        model: None,
                        effort: None,
                        cwd: None,
                        access: None,
                    },
                )?;
                params["expectedTurnId"] = json!(turn_id);
                if let Some(object) = params.as_object_mut() {
                    object.remove("model");
                    object.remove("effort");
                }
                Ok(("turn/steer", params))
            }
            Self::SendBatch {
                plan_mode,
                thread_id,
                access,
                messages,
                model,
                effort,
                cwd,
            } => batch_params(
                thread_id,
                messages,
                TurnOptions {
                    plan_mode,
                    model,
                    effort,
                    cwd,
                    access,
                },
            ),
            Self::Rename { thread_id, name } => {
                if name.trim().is_empty() || name.len() > 500 {
                    return Err(GuiError::InvalidRequest);
                }
                let mut params = thread_params(thread_id)?;
                params["name"] = json!(name.trim());
                Ok(("thread/name/set", params))
            }
            Self::Compact { thread_id } => Ok(("thread/compact/start", thread_params(thread_id)?)),
            Self::Archive { thread_id } => Ok(("thread/archive", thread_params(thread_id)?)),
            Self::Unarchive { thread_id } => Ok(("thread/unarchive", thread_params(thread_id)?)),
        }
    }
}

pub(super) fn approval_response(event: &GuiEvent, reply: ApprovalReply) -> Result<Value> {
    match event.method.as_str() {
        super::mcp_approval::METHOD => {
            super::mcp_approval::response(event, reply.decision.ok_or(GuiError::InvalidRequest)?)
        }
        "item/commandExecution/requestApproval" | "item/fileChange/requestApproval" => {
            let decision = reply.decision.ok_or(GuiError::InvalidRequest)?;
            if let Some(available) = event.params["availableDecisions"].as_array() {
                if !available.contains(&json!(decision)) {
                    return Err(GuiError::InvalidRequest);
                }
            }
            Ok(json!({"decision": decision}))
        }
        "item/tool/requestUserInput" => {
            Ok(json!({"answers": reply.answers.ok_or(GuiError::InvalidRequest)?}))
        }
        "item/permissions/requestApproval" => {
            let permissions = match reply.decision.ok_or(GuiError::InvalidRequest)? {
                Decision::Accept => event.params["permissions"].clone(),
                Decision::Decline | Decision::Cancel => json!({}),
            };
            // Grant only the exact server-requested scope, never a frontend-supplied permission profile.
            Ok(json!({"permissions": permissions, "scope": "turn"}))
        }
        _ => Err(GuiError::InvalidRequest),
    }
}
