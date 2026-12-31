//! Desktop download destination: persistent files, native verification and direct OS handoff.
#[cfg(windows)]
mod browser;
mod disk;
pub(crate) mod hosted;
mod manifest;
mod model;
mod preview;
pub(crate) mod push;
pub(crate) use preview::preview_path;
mod receiver;
#[cfg(test)]
mod session_tests;
mod sessions;
#[cfg(all(test, windows))]
mod smoke;
mod storage;
#[cfg(test)]
mod tests;
mod transfer;
pub(crate) mod write;
#[cfg(windows)]
pub(crate) use model::{valid_name, MAX_FILE_BYTES};
use model::{DownloadError, Result, Task};
use serde::{Deserialize, Serialize};
pub(crate) use storage::DownloadFileState;
use tauri::Manager;
use tauri_plugin_dialog::DialogExt;

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum DownloadFileAction {
    Owned {
        client: String,
        request: Box<DownloadFileAction>,
    },
    Session {
        client: String,
        operation: sessions::Operation,
    },
    List,
    Icon {
        id: String,
    },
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
    ReadMapExport {
        id: String,
        owner: String,
        offset: u64,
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
    Snapshot(sessions::Snapshot),
    Tasks(Vec<Task>),
    Task(Task),
    Pages { pages: usize },
    Request(Option<receiver::BlockRequest>),
    Saved(bool),
    MapBytes(String),
    Icon(Option<String>),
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
    #[cfg(all(test, windows))]
    if let Some(root) = app.try_state::<crate::web_server::download_smoke::DownloadSmokeRoot>() {
        return Ok(root.0.clone());
    }
    Ok(app
        .path()
        .app_local_data_dir()
        .map_err(|_| DownloadError::Storage)?
        .join("downloads"))
}
fn perform(app: &tauri::AppHandle, request: DownloadFileAction) -> Result<Reply> {
    let changes = push::changes(&request);
    let reply = perform_owned(app, request, None)?;
    if changes {
        push::changed(app);
    }
    Ok(reply)
}
fn perform_owned(
    app: &tauri::AppHandle,
    request: DownloadFileAction,
    client: Option<&str>,
) -> Result<Reply> {
    let root = root(app)?;
    let state = app.state::<DownloadFileState>();
    match request {
        DownloadFileAction::Owned { client, request }
            if !matches!(
                *request,
                DownloadFileAction::Owned { .. } | DownloadFileAction::Session { .. }
            ) =>
        {
            sessions::validate_client(&client)?;
            perform_owned(app, *request, Some(&client))
        }
        DownloadFileAction::Session { client, operation } => {
            sessions::perform(&state, &root, &client, operation)
        }
        DownloadFileAction::List => {
            #[cfg(windows)]
            return state
                .list_with(&root, |item| browser::restore(app, item))
                .map(Reply::Tasks);
            #[cfg(not(windows))]
            Ok(Reply::Tasks(state.list(&root)?))
        }
        DownloadFileAction::Icon { id } => icon(app, &id),
        DownloadFileAction::Remove { id } => {
            state.remove(&root, &id)?;
            Ok(Reply::Empty)
        }
        DownloadFileAction::Open { id } => launch(app, &id, "open"),
        DownloadFileAction::ReadMapExport { id, owner, offset } => {
            let entry = state.get(&root, &id)?;
            let download = entry.lock().map_err(|_| DownloadError::Storage)?;
            let record = download.record.as_ref().ok_or(DownloadError::Missing)?;
            disk::read_map_export(&download.directory, record, &owner, offset).map(Reply::MapBytes)
        }
        DownloadFileAction::Reveal { id } => launch(app, &id, "reveal"),
        DownloadFileAction::Save { id } => launch(app, &id, "save"),
        request => transfer::perform(&state, &root, request, client),
    }
}
fn ready_path(app: &tauri::AppHandle, id: &str) -> Result<std::path::PathBuf> {
    let entry = app.state::<DownloadFileState>().get(&root(app)?, id)?;
    let download = entry.lock().map_err(|_| DownloadError::Storage)?;
    disk::ready_path(
        &download.directory,
        download.record.as_ref().ok_or(DownloadError::Missing)?,
    )
}

fn icon(app: &tauri::AppHandle, id: &str) -> Result<Reply> {
    #[cfg(windows)]
    if let Some(uuid) = id
        .strip_prefix("browser-")
        .and_then(|value| uuid::Uuid::parse_str(value).ok())
    {
        let entry = app.state::<DownloadFileState>().get(&root(app)?, id)?;
        let name = {
            let download = entry.lock().map_err(|_| DownloadError::Storage)?;
            let record = download
                .record
                .as_ref()
                .filter(|record| record.task.ready() && record.task.extra.contains_key("browser"))
                .ok_or(DownloadError::Missing)?;
            record.task.name.clone()
        };
        return Ok(Reply::Icon(
            crate::provider_browser::downloads::completed_icon(app, uuid, &name),
        ));
    }
    Ok(Reply::Icon(crate::file_icons::download(&ready_path(
        app, id,
    )?)))
}

fn launch(app: &tauri::AppHandle, id: &str, action: &str) -> Result<Reply> {
    let path = ready_path(app, id)?;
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
