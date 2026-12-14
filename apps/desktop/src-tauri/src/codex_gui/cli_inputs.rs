//! Route Agent Hub attachments and explicit conversation references through the Codex host.
use super::{
    attachment_uploads, connection::connected, upload_policy, workspaces, AttachmentInput, GuiState,
};
use tauri::{AppHandle, Manager};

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
