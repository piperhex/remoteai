mod message;

use super::{Error, Result};
use crate::remote_command::project;
use message::Message;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Engine {
    Claude,
    Gemini,
}

#[derive(Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum ConversationEngine {
    Codex,
    Claude,
    Gemini,
}

#[derive(Debug, Deserialize, Serialize)]
struct AgentSession {
    engine: ConversationEngine,
    id: String,
}

impl AgentSession {
    fn validate(&self) -> Result<()> {
        bounded(&self.id, 200)?;
        if self.id.contains(['/', '\\']) || self.id.chars().any(char::is_control) {
            return Err(Error::Invalid);
        }
        Ok(())
    }
}

#[derive(Debug, Deserialize, Serialize)]
pub(crate) struct Request {
    engine: Engine,
    #[serde(skip_serializing_if = "Option::is_none")]
    phone: Option<PhoneTarget>,
    #[serde(flatten)]
    action: Action,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct PhoneTarget {
    device_id: String,
    name: String,
}

#[derive(Debug, Deserialize, Serialize, PartialEq)]
enum QueueCommand {
    #[serde(rename = "queueSendNow")]
    SendNow,
    #[serde(rename = "queueRemove")]
    Remove,
    #[serde(rename = "queueTake")]
    Take,
    #[serde(rename = "queueMoveUp")]
    MoveUp,
    #[serde(rename = "queueMoveDown")]
    MoveDown,
    #[serde(rename = "queueFlush")]
    Flush,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(
    tag = "action",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
enum Action {
    Status,
    Install,
    ThreadLinks,
    SwitchThread {
        source: AgentSession,
        target: AgentSession,
        revision: u32,
        #[serde(skip_serializing_if = "Option::is_none")]
        codex_turn_id: Option<String>,
    },
    Catalog {
        cwd: Option<String>,
        id: Option<String>,
    },
    List {
        archived: bool,
    },
    SyncList {
        archived: bool,
        search: Option<String>,
        more: Option<bool>,
        #[serde(skip_serializing_if = "Option::is_none")]
        projects: Option<bool>,
        #[serde(skip_serializing_if = "Option::is_none")]
        compact: Option<bool>,
        #[serde(skip_serializing_if = "Option::is_none")]
        project_page: Option<ProjectPage>,
        checkpoint: Option<DirectoryCheckpoint>,
    },
    Create {
        #[serde(default)]
        cwd: String,
        #[serde(skip_deserializing, skip_serializing_if = "Option::is_none")]
        project_launch: Option<project::Launch>,
        #[serde(skip_serializing_if = "Option::is_none")]
        backing: Option<bool>,
        model: String,
        mode: Option<String>,
        effort: Option<String>,
    },
    Read {
        id: String,
        cursor: Option<Cursor>,
        #[serde(skip_serializing_if = "Option::is_none")]
        previews: Option<bool>,
        #[serde(skip_serializing_if = "Option::is_none")]
        detail_id: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        detail_chunk: Option<DetailChunk>,
    },
    Send {
        #[serde(flatten)]
        message: Message,
        #[serde(skip_serializing_if = "Option::is_none")]
        enqueue: Option<bool>,
    },
    EditMessage {
        #[serde(flatten)]
        message: Message,
        target_message_id: String,
    },
    SetMode {
        id: String,
        mode: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        revision: Option<u32>,
    },
    Queue {
        id: String,
        command: QueueCommand,
        #[serde(skip_serializing_if = "Option::is_none")]
        message_id: Option<String>,
    },
    Image {
        id: String,
        source: String,
    },
    Stop {
        id: String,
    },
    Archive {
        id: String,
    },
    Approve {
        id: String,
        permission_id: String,
        action_id: String,
        answers: Option<HashMap<String, String>>,
    },
}

#[derive(Debug, Deserialize, Serialize)]
struct Cursor {
    epoch: String,
    seq: u64,
}

#[derive(Debug, Deserialize, Serialize)]
struct DetailChunk {
    token: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    offset: Option<u64>,
}

#[derive(Debug, Deserialize, Serialize)]
struct ProjectPage {
    keys: Vec<String>,
    limit: u32,
}

impl ProjectPage {
    fn validate(&self) -> Result<()> {
        if !(1..=5).contains(&self.keys.len())
            || !(1..=30).contains(&self.limit)
            || (self.keys.len() > 1 && self.limit > 5)
        {
            return Err(Error::Invalid);
        }
        for key in &self.keys {
            bounded(key, 16_400)?;
            if !key.starts_with("project:") {
                return Err(Error::Invalid);
            }
        }
        Ok(())
    }
}

#[derive(Debug, Deserialize, Serialize)]
struct DirectoryCheckpoint {
    schema: u32,
    epoch: String,
    stream: String,
    scope: String,
    revision: u64,
}

fn bounded(value: &str, limit: usize) -> Result<()> {
    if value.is_empty() || value.len() > limit || value.contains('\0') {
        return Err(Error::Invalid);
    }
    Ok(())
}

fn directory(value: &str) -> Result<()> {
    let path = std::path::Path::new(value);
    if !path.is_absolute() || !path.is_dir() {
        return Err(Error::Invalid);
    }
    Ok(())
}

impl Action {
    fn message(&mut self) -> Option<&mut Message> {
        match self {
            Self::Send { message, .. } | Self::EditMessage { message, .. } => Some(message),
            _ => None,
        }
    }
}

impl Request {
    pub(super) fn creates_session(&self) -> bool {
        matches!(self.action, Action::Create { .. })
    }

    pub(super) async fn prepare(self, app: &tauri::AppHandle) -> Result<Self> {
        let host = app.clone();
        let (mut request, references) =
            tauri::async_runtime::spawn_blocking(move || self.prepare_inputs(&host))
                .await
                .map_err(|_| Error::Invalid)??;
        if !references.is_empty() {
            let message = request.action.message().ok_or(Error::Invalid)?;
            message.reference_context = Some(
                crate::codex_gui::cli_reference_context(app, &references)
                    .await
                    .map_err(|_| Error::Worker("client.cliGui.historyFailed".to_owned()))?,
            );
        }
        Ok(request)
    }

    fn prepare_inputs(self, app: &tauri::AppHandle) -> Result<(Self, Vec<String>)> {
        let mut request = self.validate()?;
        let mut references = Vec::new();
        if let Action::Create {
            cwd,
            project_launch,
            mode,
            ..
        } = &mut request.action
        {
            if cwd.starts_with(project::PREFIX) {
                let read_only = mode.as_deref() == Some("plan");
                *project_launch = Some(
                    project::launch(app, cwd, read_only)
                        .map_err(|_| Error::Worker("client.cliGui.projectUnavailable".into()))?,
                );
            }
        }
        if let Some(message) = request.action.message() {
            references = message.prepare_files(app)?;
        }
        Ok((request, references))
    }

    pub(super) fn validate(mut self) -> Result<Self> {
        if let Some(phone) = &self.phone {
            bounded(&phone.name, 640)?;
            bounded(&phone.device_id, 128)?;
            let target = crate::codex_gui::cli_phone_context(&phone.device_id, &phone.name)
                .ok_or(Error::Invalid)?;
            if let Some(message) = self.action.message() {
                message.phone_context = Some(target);
            }
        }
        match &self.action {
            Action::SwitchThread {
                source,
                target,
                codex_turn_id,
                ..
            } => {
                source.validate()?;
                target.validate()?;
                if source.engine == target.engine {
                    return Err(Error::Invalid);
                }
                if let Some(turn_id) = codex_turn_id {
                    bounded(turn_id, 200)?;
                    if source.engine != ConversationEngine::Codex {
                        return Err(Error::Invalid);
                    }
                }
            }
            Action::SyncList {
                search,
                checkpoint,
                projects,
                project_page,
                more,
                ..
            } => {
                if let Some(page) = project_page {
                    if *projects != Some(true) || *more != Some(true) || checkpoint.is_none() {
                        return Err(Error::Invalid);
                    }
                    page.validate()?;
                }
                if search
                    .as_ref()
                    .is_some_and(|value| value.len() > 4000 || value.contains('\0'))
                {
                    return Err(Error::Invalid);
                }
                if let Some(checkpoint) = checkpoint {
                    bounded(&checkpoint.epoch, 200)?;
                    bounded(&checkpoint.stream, 200)?;
                    bounded(&checkpoint.scope, 5000)?;
                }
            }
            Action::Create {
                cwd,
                model,
                mode,
                effort,
                ..
            } => {
                if cwd.starts_with(project::PREFIX) {
                    self.validate_project(cwd)?;
                } else if !cwd.trim().is_empty() {
                    directory(cwd)?;
                }
                bounded(model, 300)?;
                if let Some(effort) = effort {
                    bounded(effort, 50)?;
                }
                if let Some(mode) = mode {
                    bounded(mode, 300)?;
                }
            }
            Action::Catalog { cwd, id } => {
                if let Some(cwd) = cwd {
                    if cwd.starts_with(project::PREFIX) {
                        self.validate_project(cwd)?;
                    } else {
                        directory(cwd)?;
                    }
                }
                if let Some(id) = id {
                    bounded(id, 200)?;
                }
            }
            Action::Send { message, .. } => message.validate(None)?,
            Action::EditMessage {
                message,
                target_message_id,
            } if matches!(self.engine, Engine::Claude) => {
                message.validate(Some(target_message_id))?;
            }
            Action::SetMode { id, mode, .. } if matches!(self.engine, Engine::Claude) => {
                bounded(id, 200)?;
                bounded(mode, 300)?;
            }
            Action::EditMessage { .. } | Action::SetMode { .. } => return Err(Error::Invalid),
            Action::Read {
                id,
                cursor,
                detail_id,
                detail_chunk,
                previews,
            } => {
                bounded(id, 200)?;
                if let Some(detail_id) = detail_id {
                    bounded(detail_id, 256)?;
                }
                if let Some(chunk) = detail_chunk {
                    if detail_id.is_none() || *previews == Some(true) {
                        return Err(Error::Invalid);
                    }
                    bounded(&chunk.token, 200)?;
                }
                if let Some(cursor) = cursor {
                    bounded(&cursor.epoch, 200)?;
                }
            }
            Action::Queue {
                id,
                command,
                message_id,
            } => {
                bounded(id, 200)?;
                if *command != QueueCommand::Flush {
                    bounded(message_id.as_deref().ok_or(Error::Invalid)?, 200)?;
                }
            }
            Action::Stop { id } | Action::Archive { id } => bounded(id, 200)?,
            Action::Image { id, source } => {
                bounded(id, 200)?;
                let digest = source.strip_prefix("chat-image://").ok_or(Error::Invalid)?;
                if digest.len() != 64 || !digest.bytes().all(|b| b.is_ascii_hexdigit()) {
                    return Err(Error::Invalid);
                }
            }
            Action::Approve {
                id,
                permission_id,
                action_id,
                answers,
            } => {
                bounded(id, 200)?;
                bounded(permission_id, 200)?;
                bounded(action_id, 500)?;
                if let Some(answers) = answers {
                    if answers.len() > 20 {
                        return Err(Error::Invalid);
                    }
                    for (key, value) in answers {
                        bounded(key, 4000)?;
                        bounded(value, 20_000)?;
                    }
                }
            }
            _ => {}
        }
        Ok(self)
    }

    fn validate_project(&self, cwd: &str) -> Result<()> {
        if self.phone.is_some() {
            return Err(Error::Invalid);
        }
        project::split(cwd).map_err(|_| Error::Invalid)?;
        Ok(())
    }
}

#[cfg(test)]
mod tests;
