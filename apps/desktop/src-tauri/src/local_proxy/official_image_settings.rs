//! The originating proxy owns the preference, even after account switching or URL normalization.
use super::{gui_routing, websocket_settings::Scope};
use crate::storage;
use std::{
    cell::RefCell,
    fs, io,
    path::{Path, PathBuf},
};
use tauri::{AppHandle, Manager, Runtime};

const READ_ERROR: &str = "client.workspaceActions.couldNotLoadSettingsPleaseTryAgain";
const WRITE_ERROR: &str = "client.configEditor.couldNotSavePleaseTryAgain";

fn path<R: Runtime>(app: &AppHandle<R>, scope: Scope) -> Result<PathBuf, String> {
    let file = match scope {
        Scope::AgentHub => "agent-hub-image-reuse.json",
        Scope::Local => "local-proxy-image-reuse.json",
    };
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|_| READ_ERROR)?
        .join(file))
}

fn read(path: &Path) -> Result<bool, String> {
    match fs::read(path) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(|_| READ_ERROR.into()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(true),
        Err(_) => Err(READ_ERROR.into()),
    }
}

thread_local! {
    static PREFERENCE: RefCell<Option<PathBuf>> = const { RefCell::new(None) };
}

pub(super) struct RequestScope(Option<PathBuf>);

impl RequestScope {
    pub(super) fn enter<R: Runtime>(app: &AppHandle<R>, url: &str) -> Self {
        let scope = if gui_routing::upstream_path(url).is_some() {
            Scope::AgentHub
        } else {
            Scope::Local
        };
        Self(PREFERENCE.replace(path(app, scope).ok()))
    }
}

impl Drop for RequestScope {
    fn drop(&mut self) {
        PREFERENCE.set(self.0.take());
    }
}

/// Only read on image requests. An unreadable preference must never grant permission to upload.
pub(super) fn enabled() -> bool {
    PREFERENCE.with_borrow(|path| path.as_deref().and_then(|p| read(p).ok()).unwrap_or(false))
}

#[tauri::command]
pub(crate) async fn proxy_image_reuse<R: Runtime>(
    app: AppHandle<R>,
    scope: Scope,
) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || read(&path(&app, scope)?))
        .await
        .map_err(|_| READ_ERROR.to_owned())?
}

#[tauri::command]
pub(crate) async fn set_proxy_image_reuse<R: Runtime>(
    app: AppHandle<R>,
    scope: Scope,
    enabled: bool,
) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || {
        storage::write_json_atomic(&path(&app, scope)?, &enabled.into())
            .map_err(|_| WRITE_ERROR.to_owned())?;
        Ok(enabled)
    })
    .await
    .map_err(|_| WRITE_ERROR.to_owned())?
}
