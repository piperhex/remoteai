//! Authenticated LAN adapters use task IDs, never browser-provided filesystem paths.
use super::{disk, model::DownloadError, DownloadFileState};
use std::path::Path;
use tauri::Manager;

pub(crate) const MAX_WRITE_BYTES: usize = super::model::MAX_WRITE_BYTES;

pub(crate) fn write(
    app: &tauri::AppHandle,
    id: &str,
    bytes: &[u8],
    options: (Option<u64>, &str),
) -> Result<serde_json::Value, String> {
    super::sessions::validate_client(options.1).map_err(|error| error.to_string())?;
    let receipt = super::write::write_bytes(
        app,
        id,
        bytes,
        super::write::WriteOptions {
            offset: options.0,
            client: Some(options.1),
        },
    )
    .map_err(|error| error.to_string())?;
    serde_json::to_value(receipt).map_err(|_| DownloadError::Storage.to_string())
}

/// Retain an immutable ready file for a short-lived browser ticket, even if its record is removed.
pub(crate) fn snapshot(app: &tauri::AppHandle, id: &str, target: &Path) -> Result<String, String> {
    snapshot_file(app, id, target).map_err(|error| error.to_string())
}

fn snapshot_file(app: &tauri::AppHandle, id: &str, target: &Path) -> super::model::Result<String> {
    let entry = app
        .state::<DownloadFileState>()
        .get(&super::root(app)?, id)?;
    let download = entry.lock().map_err(|_| DownloadError::Storage)?;
    let record = download.record.as_ref().ok_or(DownloadError::Missing)?;
    let source = disk::ready_path(&download.directory, record)?;
    // The ticket's temporary directory may be on another volume. Copy only in that case.
    if std::fs::hard_link(&source, target).is_err() {
        std::fs::copy(source, target)?;
    }
    Ok(record.task.name.clone())
}
