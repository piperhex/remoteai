//! Open or reveal verified downloads locally, using bounded temporary writes.
use std::sync::{Arc, Mutex};

use serde::Deserialize;
use tauri::Manager;

mod ready;
#[cfg(test)]
mod smoke;
mod storage;
pub(crate) mod write;
use storage::{DownloadFiles, OpenError};

#[derive(Default)]
pub(crate) struct DownloadFileState(Mutex<DownloadFiles>);

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum DownloadFileAction {
    Begin { name: String, size: u64 },
    Open { id: String },
    Reveal { id: String },
    Cancel { id: String },
    Reuse { id: String, reveal: bool },
}

#[tauri::command]
pub(crate) async fn download_file_action(
    app: tauri::AppHandle,
    request: DownloadFileAction,
) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || perform(&app, request))
        .await
        .map_err(|_| OpenError::Storage.to_string())?
        .map_err(|error| error.to_string())
}

fn perform(
    app: &tauri::AppHandle,
    request: DownloadFileAction,
) -> Result<Option<String>, OpenError> {
    let reveal = matches!(&request, DownloadFileAction::Reveal { .. });
    let state = app.state::<DownloadFileState>();
    let mut files = state.0.lock().map_err(|_| OpenError::Storage)?;
    match request {
        DownloadFileAction::Begin { name, size } => {
            return files.begin(&name, size).map(Some);
        }
        DownloadFileAction::Reuse { id, reveal } => {
            let download = files.opened(&id);
            drop(files);
            if let Some(download) = download.filter(|value| value.is_valid()) {
                launch(&download, reveal)?;
                return Ok(Some(id));
            }
            return Ok(None);
        }
        DownloadFileAction::Cancel { id } => files.cancel(&id),
        DownloadFileAction::Open { id } | DownloadFileAction::Reveal { id } => {
            let download = files.take(&id)?;
            drop(files);
            // Release the shared lock before flushing or asking another application to start.
            let download = Arc::new(download.finish()?);
            launch(&download, reveal)?;
            state
                .0
                .lock()
                .map_err(|_| OpenError::Storage)?
                .retain(id, download);
        }
    }
    Ok(None)
}

fn launch(download: &ready::ReadyDownload, reveal: bool) -> Result<(), OpenError> {
    if reveal {
        tauri_plugin_opener::reveal_item_in_dir(&download.path).map_err(|_| OpenError::Storage)
    } else {
        tauri_plugin_opener::open_path(&download.path, None::<&str>).map_err(|_| OpenError::Open)
    }
}

#[cfg(test)]
mod tests {
    use super::DownloadFileAction;

    #[test]
    fn reveal_accepts_only_a_managed_download_id() {
        let action =
            serde_json::from_str::<DownloadFileAction>(r#"{"action":"reveal","id":"download"}"#)
                .unwrap();
        assert!(matches!(action, DownloadFileAction::Reveal { id } if id == "download"));
        assert!(serde_json::from_str::<DownloadFileAction>(
            r#"{"action":"reveal","id":"download","path":"C:/private.txt"}"#
        )
        .is_err());
    }
}
