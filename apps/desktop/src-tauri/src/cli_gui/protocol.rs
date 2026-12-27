use super::{Error, Result};
use crate::codex_gui::{upload_policy::TransferMode, AttachmentInput};
use crate::remote_command::project;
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
        id: String,
        text: String,
        message_id: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        context: Option<String>,
        #[serde(skip_deserializing, skip_serializing_if = "Option::is_none")]
        reference_context: Option<String>,
        // A device target persists through a queue, whereas an engine handoff is single-use.
        #[serde(skip_deserializing, skip_serializing_if = "Option::is_none")]
        phone_context: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        revision: Option<u32>,
        model: Option<String>,
        effort: Option<String>,
        #[serde(default)]
        images: Vec<String>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        attachments: Vec<AttachmentInput>,
        #[serde(default, skip_serializing)]
        transfer_mode: TransferMode,
        #[serde(skip_serializing_if = "Option::is_none")]
        enqueue: Option<bool>,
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
        if let Action::Send {
            reference_context, ..
        } = &mut request.action
        {
            if !references.is_empty() {
                *reference_context = Some(
                    crate::codex_gui::cli_reference_context(app, &references)
                        .await
                        .map_err(|_| Error::Worker("client.cliGui.historyFailed".to_owned()))?,
                );
            }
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
        if let Action::Send {
            attachments,
            transfer_mode,
            context,
            ..
        } = &mut request.action
        {
            if !attachments.is_empty() {
                references = crate::codex_gui::prepare_cli_files(app, attachments, *transfer_mode)
                    .map_err(Error::Worker)?;
                let documents = crate::codex_gui::cli_discovery_context(attachments)
                    .map_err(|_| Error::Invalid)?;
                if !documents.is_empty() {
                    let value = context.get_or_insert_with(String::new);
                    if !value.is_empty() {
                        value.push('\n');
                    }
                    value.push_str(&documents);
                    bounded(value, 128_000)?;
                }
            }
        }
        Ok((request, references))
    }

    pub(super) fn validate(mut self) -> Result<Self> {
        if let Some(phone) = &self.phone {
            bounded(&phone.name, 640)?;
            bounded(&phone.device_id, 128)?;
            let target = crate::codex_gui::cli_phone_context(&phone.device_id, &phone.name)
                .ok_or(Error::Invalid)?;
            if let Action::Send { phone_context, .. } = &mut self.action {
                *phone_context = Some(target);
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
            Action::Send {
                id,
                text,
                message_id,
                model,
                effort,
                images,
                attachments,
                context,
                ..
            } => {
                bounded(id, 200)?;
                validate_images(images)?;
                if let Some(context) = context {
                    bounded(context, 128_000)?;
                }
                if text.len() > 1_000_000
                    || text.contains('\0')
                    || attachments.len() > 32
                    || (text.trim().is_empty() && images.is_empty() && attachments.is_empty())
                {
                    return Err(Error::Invalid);
                }
                bounded(message_id, 200)?;
                if let Some(model) = model {
                    bounded(model, 300)?;
                }
                if let Some(effort) = effort {
                    bounded(effort, 50)?;
                }
            }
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
        if !matches!(self.engine, Engine::Claude) || self.phone.is_some() {
            return Err(Error::Invalid);
        }
        project::split(cwd).map_err(|_| Error::Invalid)?;
        Ok(())
    }
}

fn validate_images(images: &[String]) -> Result<()> {
    const MAX_IMAGES: usize = 8;
    const MAX_IMAGE_CHARS: usize = 6 * 1024 * 1024;
    if images.len() > MAX_IMAGES || images.iter().map(String::len).sum::<usize>() > MAX_IMAGE_CHARS
    {
        return Err(Error::Invalid);
    }
    for image in images {
        let (header, data) = image.split_once(',').ok_or(Error::Invalid)?;
        if !matches!(
            header,
            "data:image/png;base64"
                | "data:image/jpeg;base64"
                | "data:image/webp;base64"
                | "data:image/gif;base64"
        ) || data.is_empty()
            || data.len() > MAX_IMAGE_CHARS
            || !data
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'/' | b'='))
        {
            return Err(Error::Invalid);
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests;
