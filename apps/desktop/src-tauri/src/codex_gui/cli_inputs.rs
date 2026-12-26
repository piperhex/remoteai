//! Route Agent Hub attachments and explicit conversation references through the Codex host.
use super::{
    attachment_uploads, connection::connected, upload_policy, workspaces, AttachmentInput, GuiState,
};
use tauri::{AppHandle, Manager};

/// External engines receive source and snapshot details, without a live Codex MCP capability.
pub(crate) fn cli_discovery_context(
    items: &[AttachmentInput],
) -> std::result::Result<String, String> {
    let parts = items
        .iter()
        .filter_map(|item| {
            item.discovery
                .as_ref()
                .map(|source| source.context(&item.name, &item.path))
        })
        .collect::<super::Result<Vec<_>>>()
        .map_err(|error| error.to_string())?;
    Ok(parts
        .iter()
        .filter_map(|part| part["text"].as_str())
        .collect::<Vec<_>>()
        .join("\n"))
}

/// Keep the same structured, host-generated target context when an Agent Hub chat switches engines.
pub(crate) fn cli_phone_context(id: &str, name: &str) -> Option<String> {
    let path = format!("{}{id}", super::computer_reference::PREFIX);
    super::computer_reference::inputs(&path, name)
        .ok()?
        .first()?["text"]
        .as_str()
        .map(str::to_owned)
}

/// Called by the CLI request worker on its blocking task, just like ordinary Codex uploads.
pub(crate) fn prepare_cli_files(
    app: &AppHandle,
    attachments: &mut [AttachmentInput],
    mode: upload_policy::TransferMode,
) -> std::result::Result<Vec<String>, String> {
    let limits = app
        .state::<GuiState>()
        .upload_policy
        .snapshot()
        .map_err(|e| e.to_string())?;
    let root = workspaces::prepare_root(app).map_err(|e| e.to_string())?;
    attachment_uploads::prepare_files(attachments, mode, &root, limits).map_err(|e| e.to_string())
}

/// Only explicitly referenced Codex conversations are available to the external CLI.
pub(crate) async fn cli_reference_context(
    app: &AppHandle,
    references: &[String],
) -> std::result::Result<String, String> {
    let client = connected(&app.state::<GuiState>())
        .await
        .map_err(|e| e.to_string())?;
    let snapshots = client
        .reference_snapshots(references)
        .await
        .map_err(|e| e.to_string())?;
    Ok(snapshots
        .iter()
        .filter_map(|item| item["text"].as_str())
        .collect::<Vec<_>>()
        .join("\n"))
}
