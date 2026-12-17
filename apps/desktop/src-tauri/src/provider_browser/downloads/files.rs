use super::{Action, Error, Result};
#[cfg(windows)]
use std::path::Path;
use std::path::PathBuf;
use tauri::{AppHandle, Manager};
use tauri_plugin_opener::OpenerExt;

fn record(app: &AppHandle, id: &str) -> Result<PathBuf> {
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|_| Error::Unavailable)?
        .join("browser-download-records")
        .join(format!("{id}.json")))
}

#[cfg(windows)]
pub(super) fn completed(app: AppHandle, id: String, path: PathBuf) {
    tauri::async_runtime::spawn_blocking(move || {
        if let Err(error) = save_record(&app, &id, &path) {
            eprintln!("Browser download record failed: {error}");
        }
    });
}

#[cfg(windows)]
pub(super) fn save_record(app: &AppHandle, id: &str, path: &Path) -> Result<()> {
    let record = record(app, id)?;
    std::fs::create_dir_all(record.parent().ok_or(Error::Unavailable)?)
        .map_err(|_| Error::Unavailable)?;
    let value = serde_json::to_vec(path).map_err(|_| Error::Unavailable)?;
    std::fs::write(record, value).map_err(|_| Error::Unavailable)
}

pub(super) fn open(app: &AppHandle, id: &str, action: Action, live: Option<PathBuf>) -> Result<()> {
    let path = match live {
        Some(path) => path,
        None => recorded_path(app, id)?,
    };
    if !path.is_file() {
        return Err(Error::Unavailable);
    }
    if matches!(action, Action::Reveal) {
        tauri_plugin_opener::reveal_item_in_dir(&path).map_err(|_| Error::Unavailable)
    } else {
        app.opener()
            .open_path(path.to_string_lossy(), None::<&str>)
            .map_err(|_| Error::Unavailable)
    }
}

fn recorded_path(app: &AppHandle, id: &str) -> Result<PathBuf> {
    let value = std::fs::read(record(app, id)?).map_err(|_| Error::Unavailable)?;
    serde_json::from_slice(&value).map_err(|_| Error::Unavailable)
}

#[cfg(windows)]
pub(crate) fn completed_icon(app: &AppHandle, id: uuid::Uuid, name: &str) -> Option<String> {
    let path = preview_path(app, id, name)?;
    path.is_file()
        .then(|| crate::file_icons::download(&path))
        .flatten()
}

pub(crate) fn preview_path(app: &AppHandle, id: uuid::Uuid, name: &str) -> Option<PathBuf> {
    let id = id.hyphenated().to_string();
    let path = recorded_path(app, &id);
    // The UI may observe completion just before the worker persists the destination.
    #[cfg(windows)]
    let path = path.or_else(|_| target(app, &id, name));
    #[cfg(not(windows))]
    let _ = name;
    path.ok()
}

#[cfg(windows)]
pub(super) fn target(app: &AppHandle, id: &str, suggested: &str) -> Result<PathBuf> {
    let name = Path::new(suggested).file_name().ok_or(Error::Invalid)?;
    // Each transfer owns a unique directory, so identical names never overwrite an existing download.
    Ok(app
        .path()
        .download_dir()
        .map_err(|_| Error::Unavailable)?
        .join("Remote AI")
        .join(id)
        .join(name))
}
