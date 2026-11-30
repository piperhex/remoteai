//! Desktop download destination: persistent files, native verification and direct OS handoff.
mod disk;
mod manifest;
mod model;
mod receiver;
#[cfg(all(test, windows))]
mod smoke;
mod storage;
#[cfg(test)]
mod tests;
mod transfer;
pub(crate) mod write;
use model::{DownloadError, Result, Task};
use serde::{Deserialize, Serialize};
pub(crate) use storage::DownloadFileState;
use tauri::Manager;
use tauri_plugin_dialog::DialogExt;

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum DownloadFileAction {
    List,
    Put {
        task: Task,
    },
    Reset {
        task: Task,
    },
    ImportBegin {
        task: Task,
    },
    ImportEnd {
        task: Task,
    },
    BeginLegacy {
        task: Task,
    },
    Legacy {
        id: String,
        offset: u64,
        data: String,
    },
    BeginBulk {
        task: Task,
        manifest: model::Manifest,
    },
    Page {
        id: String,
        page: model::ManifestPage,
    },
    StartBulk {
        id: String,
        material: receiver::ReceiverKey,
    },
    Next {
        id: String,
    },
    Stop {
        id: String,
    },
    Remove {
        id: String,
    },
    Open {
        id: String,
    },
    Reveal {
        id: String,
    },
    Save {
        id: String,
    },
}
#[derive(Serialize)]
#[serde(untagged)]
pub(crate) enum Reply {
    Tasks(Vec<Task>),
    Task(Task),
    Pages { pages: usize },
    Request(Option<receiver::BlockRequest>),
    Saved(bool),
    Empty,
}
#[tauri::command]
pub(crate) async fn download_file_action(
    app: tauri::AppHandle,
    request: DownloadFileAction,
) -> std::result::Result<Reply, String> {
    tauri::async_runtime::spawn_blocking(move || perform(&app, request))
        .await
        .map_err(|_| DownloadError::Storage.to_string())?
        .map_err(|error| error.to_string())
}
fn root(app: &tauri::AppHandle) -> Result<std::path::PathBuf> {
    Ok(app
        .path()
        .app_local_data_dir()
        .map_err(|_| DownloadError::Storage)?
        .join("downloads"))
}
fn perform(app: &tauri::AppHandle, request: DownloadFileAction) -> Result<Reply> {
    let root = root(app)?;
    let state = app.state::<DownloadFileState>();
    match request {
        DownloadFileAction::List => Ok(Reply::Tasks(state.list(&root)?)),
        DownloadFileAction::Remove { id } => {
            state.remove(&root, &id)?;
            Ok(Reply::Empty)
        }
        DownloadFileAction::Open { id } => launch(app, &id, "open"),
        DownloadFileAction::Reveal { id } => launch(app, &id, "reveal"),
        DownloadFileAction::Save { id } => launch(app, &id, "save"),
        request => transfer::perform(&state, &root, request),
    }
}
fn launch(app: &tauri::AppHandle, id: &str, action: &str) -> Result<Reply> {
    let entry = app.state::<DownloadFileState>().get(&root(app)?, id)?;
    let path = {
        let download = entry.lock().map_err(|_| DownloadError::Storage)?;
        disk::ready_path(
            &download.directory,
            download.record.as_ref().ok_or(DownloadError::Missing)?,
        )?
    };
    // No shared lock, file reads, hashing or materialization while launching the OS handler.
    match action {
        "reveal" => {
            tauri_plugin_opener::reveal_item_in_dir(&path).map_err(|_| DownloadError::Missing)?
        }
        "save" => {
            let selected = app
                .dialog()
                .file()
                .set_file_name(path.file_name().unwrap_or_default().to_string_lossy())
                .blocking_save_file();
            let Some(selected) = selected else {
                return Ok(Reply::Saved(false));
            };
            let selected = selected.into_path().map_err(|_| DownloadError::Invalid)?;
            if selected != path {
                std::fs::copy(&path, selected)?;
            }
            return Ok(Reply::Saved(true));
        }
        _ => tauri_plugin_opener::open_path(&path, None::<&str>)
            .map_err(|_| DownloadError::Missing)?,
    }
    Ok(Reply::Empty)
}
