//! External routing uses the existing proxy. Only managed account metadata crosses the IPC boundary.
use super::{store, Error, Result};
use crate::{local_proxy, providers, storage};
use serde_json::Value;
use std::{path::Path, sync::Mutex};
use tauri::{AppHandle, Runtime};

// Serialize activation and removal without blocking token renewal or account listing.
static ROUTE: Mutex<()> = Mutex::new(());

pub(super) fn list<R: Runtime>(app: &AppHandle<R>, root: &Path) -> Result<Value> {
    // A missing external Codex home must not hide a saved login or its quota in Agent Hub.
    let state = storage::resolve_paths(app).and_then(|paths| storage::try_read_state(&paths));
    match state {
        Ok(state) => store::list(
            root,
            state.active_provider_id.as_deref(),
            Some(local_proxy::is_running()),
        ),
        Err(error) => {
            eprintln!("External account status unavailable: {error}");
            store::list(root, None, None)
        }
    }
}

/// Keep OAuth data in the account vault and write only the local proxy and model catalog to clients.
pub(crate) fn activate<R: Runtime>(app: &AppHandle<R>, id: &str) -> Result<()> {
    let _guard = ROUTE.lock().map_err(|_| Error::Busy)?;
    let paths = storage::resolve_paths(app).map_err(|_| Error::Storage)?;
    let provider = store::managed_provider(&paths, id)?;
    if !local_proxy::is_running() {
        return Err(Error::ProxyRequired);
    }
    providers::activate_logical_provider(app, &paths, &provider).map_err(|_| Error::Switch)?;
    super::notify_accounts(app)
}

pub(super) fn deactivate<R: Runtime>(app: &AppHandle<R>, id: &str) -> Result<()> {
    if !store::is_id(id) {
        return Err(Error::Invalid);
    }
    let _guard = ROUTE.lock().map_err(|_| Error::Busy)?;
    providers::disable_selected_provider(app.clone(), Some(id)).map_err(|_| Error::Switch)?;
    super::notify_accounts(app)
}

pub(super) fn delete<R: Runtime>(app: &AppHandle<R>, root: &Path, id: &str) -> Result<()> {
    let _guard = ROUTE.lock().map_err(|_| Error::Busy)?;
    let paths = storage::resolve_paths(app).map_err(|_| Error::Storage)?;
    let state = storage::try_read_state(&paths).map_err(|_| Error::Storage)?;
    if state.active_provider_id.as_deref() == Some(id) {
        return Err(Error::Changed);
    }
    store::delete(root, id)?;
    crate::codex_gui::account_selection::clear_removed_provider(app, id).map_err(|_| Error::Storage)
}
