use super::{
    bridge::{Documents, Outcome},
    editor::{Failure, Result, WorkingCopy},
    Grant, Module,
};
use crate::codex_gui::{protocol::GuiEvent, upload_policy::UploadLimits, workspaces, GuiState};
use serde::Deserialize;
use serde_json::{json, Value};
use std::path::Path;
use tauri::{AppHandle, Manager};
use uuid::Uuid;

const MIB: usize = 1024 * 1024;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Arguments {
    thread_id: String,
    reference_id: Uuid,
    action: Action,
    revision: Option<Uuid>,
    text: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
enum Action {
    Read,
    Save,
}

fn parse(params: &Value) -> Result<Arguments> {
    let args: Arguments =
        serde_json::from_value(params["arguments"].clone()).map_err(|_| Failure::Invalid)?;
    if args.thread_id.is_empty()
        || args.thread_id.len() > 200
        || args.reference_id.is_nil()
        || params["_meta"]["x-codex-turn-metadata"]
            .get("thread_id")
            .is_some_and(|thread| thread.as_str() != Some(&args.thread_id))
    {
        return Err(Failure::Unavailable);
    }
    match args.action {
        Action::Read if args.revision.is_some() || args.text.is_some() => Err(Failure::Invalid),
        Action::Save if args.revision.is_none() => Err(Failure::Invalid),
        _ => Ok(args),
    }
}

#[cfg(test)]
#[path = "round_trip.rs"]
mod tests;

fn byte_limit(grant: &Grant, policy: UploadLimits) -> usize {
    let limit = match grant.module {
        Module::Notes | Module::Boards => 16 * MIB,
        Module::MindMap => 4 * MIB,
        Module::Workbooks => 50 * MIB,
        Module::Presentations => 64 * MIB,
        Module::Lounge | Module::Webhooks => 0,
    };
    if grant.direct {
        limit
    } else {
        limit.min(policy.file_bytes).min(policy.total_bytes)
    }
}

/// Runs on the dedicated authenticated MCP request worker, never a Tauri UI command.
pub(in crate::codex_gui) async fn execute(app: AppHandle, params: Value) -> Value {
    let result = async {
        let args = parse(&params)?;
        let state = app.state::<GuiState>();
        let root = workspaces::prepare_root(&app).map_err(|_| Failure::Unavailable)?;
        let policy = state
            .upload_policy
            .snapshot()
            .map_err(|_| Failure::Unavailable)?;
        state
            .documents
            .run(args, &root, policy, |event| {
                crate::codex_gui::web::publish(&app, "codex-gui-event", event);
            })
            .await
    }
    .await;
    result.unwrap_or_else(|error| json!({"error":error.to_string()}))
}

impl Documents {
    async fn run(
        &self,
        args: Arguments,
        root: &Path,
        policy: UploadLimits,
        publish: impl FnOnce(GuiEvent),
    ) -> Result<Value> {
        let entry = self
            .lookup(args.reference_id, &args.thread_id)
            .await
            .ok_or(Failure::Unavailable)?;
        let grant = &entry.grant;
        if matches!(grant.module, Module::Lounge | Module::Webhooks) {
            return Err(Failure::Unavailable);
        }
        let writable = grant.writable && self.can_write(&grant.thread, None).await;
        let limit = byte_limit(grant, policy);
        let mut working = entry.working.try_lock().map_err(|_| Failure::Busy)?;
        let command = match args.action {
            Action::Read => {
                json!({"action":"read","module":grant.module,"id":grant.id,"limit":limit})
            }
            Action::Save => {
                if !writable {
                    return Err(Failure::ReadOnly);
                }
                let revision = args.revision.ok_or(Failure::Invalid)?;
                let change = working
                    .as_ref()
                    .ok_or(Failure::Changed)?
                    .change(grant, revision, args.text, limit)?;
                // Consume the revision before dispatch. A lost acknowledgement must not replay the save.
                *working = None;
                change
            }
        };
        match self.exchange(grant, command, publish).await {
            Some(Outcome::Read { data }) if matches!(args.action, Action::Read) => {
                let (copy, mut response) = WorkingCopy::create(root, &data, grant, limit)?;
                if !writable {
                    response["canSave"] = json!(false);
                }
                *working = Some(copy);
                Ok(response)
            }
            Some(Outcome::Saved) if matches!(args.action, Action::Save) => Ok(
                json!({"status":"saved","referenceId":grant.reference,"module":grant.module,"documentId":grant.id}),
            ),
            Some(Outcome::Changed) => Err(Failure::Changed),
            Some(Outcome::Invalid) => Err(Failure::Invalid),
            Some(Outcome::TooLarge) => Err(Failure::TooLarge),
            Some(Outcome::Unavailable) => Err(Failure::Unavailable),
            _ if matches!(args.action, Action::Save) => Err(Failure::Unconfirmed),
            _ => Err(Failure::Unavailable),
        }
    }
}
