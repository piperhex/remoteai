use super::{
    errors, history, http_client, prepare_package, release, root, store, valid_version, CliStatus,
    GuiError, Installed, ReleaseInfo, Result, UpdatePolicy,
};
use std::{
    path::Path,
    sync::{Mutex, OnceLock},
};
use tauri::{AppHandle, Manager};

#[path = "release_announcements.rs"]
pub(crate) mod announcements;
#[path = "release_auto_update.rs"]
mod automatic;

#[derive(Default)]
pub(crate) struct CliUpdateState {
    startup: OnceLock<()>,
    scheduler: OnceLock<()>,
    pub(super) catalog: history::ReleaseCatalog,
    pub(super) metadata: Mutex<()>,
    // Copying a package must not block status reads or installation metadata updates.
    pub(super) publication: Mutex<()>,
    // Serialize package writes without blocking other callers from discovering newer releases.
    download: tokio::sync::Mutex<()>,
    // Pausing must not wait for a slow background download.
    selection: tokio::sync::Mutex<()>,
    resume: tokio::sync::Notify,
    triggers: announcements::Triggers,
}

impl CliUpdateState {
    /// Never overlap explicit choices from different windows, phones or desktop clients.
    pub(super) fn begin_selection(&self) -> Result<tokio::sync::MutexGuard<'_, ()>> {
        self.selection
            .try_lock()
            .map_err(|_| GuiError::UpdateInProgress)
    }
}

/// Cleanup runs only on a blocking worker and cannot overlap publication or activation.
pub(crate) fn with_cleanup_guard<T>(
    app: &AppHandle,
    action: impl FnOnce() -> std::result::Result<T, crate::storage_cleanup::Error>,
) -> std::result::Result<T, crate::storage_cleanup::Error> {
    let state = app.state::<CliUpdateState>();
    let busy = || crate::storage_cleanup::Error::Busy;
    let _selection = state.selection.try_lock().map_err(|_| busy())?;
    let _download = state.download.try_lock().map_err(|_| busy())?;
    let _publication = state.publication.try_lock().map_err(|_| busy())?;
    let _metadata = state.metadata.try_lock().map_err(|_| busy())?;
    action()
}

/// Every reader shares this barrier, including plugins and scheduled conversations.
/// Only cached packages from a previous run can be activated here.
pub(super) fn initialize(app: &AppHandle) {
    app.state::<CliUpdateState>().startup.get_or_init(|| {
        if let Err(error) = root(app).and_then(|root| store::activate(&root)) {
            eprintln!("Codex GUI cached update could not be applied: {error}");
        }
    });
}

pub(crate) fn start(app: &AppHandle) {
    app.state::<CliUpdateState>()
        .scheduler
        .get_or_init(|| automatic::start(app.clone()));
}

pub(super) fn status(app: &AppHandle) -> Result<CliStatus> {
    initialize(app);
    let state = app.state::<CliUpdateState>();
    let _metadata = state
        .metadata
        .lock()
        .map_err(|error| errors::failure("lock installation records", &error, GuiError::Install))?;
    store::status(&root(app)?)
}

fn check(app: &AppHandle) -> Result<ReleaseInfo> {
    initialize(app);
    if matches!(
        store::installed(&root(app)?)?.policy,
        UpdatePolicy::Pinned { .. }
    ) {
        return Err(GuiError::VersionPinned);
    }
    let (version, asset) = release(&http_client()?, None)?;
    let state = app.state::<CliUpdateState>();
    let _guard = state
        .metadata
        .lock()
        .map_err(|error| errors::failure("lock installation records", &error, GuiError::Install))?;
    store::remember(
        &root(app)?,
        ReleaseInfo {
            version,
            size: asset.size,
            ready: false,
        },
    )
}

#[tauri::command]
pub(crate) async fn codex_gui_cli_check(
    app: AppHandle,
) -> std::result::Result<ReleaseInfo, String> {
    tauri::async_runtime::spawn_blocking(move || check(&app))
        .await
        .map_err(|_| GuiError::Release.to_string())?
        .map_err(|error| error.to_string())
}

fn prepare(app: &AppHandle, activate: bool) -> Result<ReleaseInfo> {
    initialize(app);
    let root = root(app)?;
    let state = app.state::<CliUpdateState>();
    prepare_latest(&root, &state.metadata, activate, |candidate| {
        let (_, asset) = release(&http_client()?, Some(&candidate.version))?;
        prepare_package(app, &candidate.version, &asset, !activate)
    })
}

fn prepare_latest(
    root: &Path,
    metadata: &Mutex<()>,
    activate: bool,
    mut download: impl FnMut(&ReleaseInfo) -> Result<()>,
) -> Result<ReleaseInfo> {
    loop {
        let candidate = {
            let _guard = metadata.lock().map_err(|error| {
                errors::failure("lock installation records", &error, GuiError::Install)
            })?;
            let policy = store::installed(root)?.policy;
            if matches!(policy, UpdatePolicy::Pinned { .. }) {
                return Err(GuiError::VersionPinned);
            }
            let candidate = store::pending(root)?.ok_or(GuiError::Release)?;
            if !activate && policy != UpdatePolicy::Automatic {
                return Ok(candidate);
            }
            candidate
        };
        let outcome = if candidate.ready {
            Ok(())
        } else {
            download(&candidate)
        };
        let _guard = metadata.lock().map_err(|error| {
            errors::failure("lock installation records", &error, GuiError::Install)
        })?;
        let current = store::pending(root)?.ok_or(GuiError::Release)?;
        if current.version != candidate.version {
            // A newer check won while this download was running. Never publish/activate the stale result.
            continue;
        }
        outcome?;
        if !current.ready {
            return Err(GuiError::Install);
        }
        if activate {
            store::activate_latest(root, true)?;
        }
        return Ok(current);
    }
}

#[cfg(test)]
#[path = "release_updates_tests.rs"]
mod tests;

async fn prepare_serialized(app: AppHandle, activate: bool) -> Result<ReleaseInfo> {
    let state = app.state::<CliUpdateState>();
    let _guard = state.download.lock().await;
    let worker_app = app.clone();
    let prepared = tauri::async_runtime::spawn_blocking(move || prepare(&worker_app, activate))
        .await
        .map_err(|error| errors::failure("run installation worker", &error, GuiError::Install))??;
    if !activate {
        automatic::apply_ready(&app).await?;
    }
    Ok(prepared)
}

#[tauri::command]
pub(crate) async fn codex_gui_cli_prepare(
    app: AppHandle,
) -> std::result::Result<ReleaseInfo, String> {
    prepare_serialized(app, false)
        .await
        .map_err(|error| error.to_string())
}

pub(super) async fn install(app: AppHandle) -> Result<Installed> {
    let state = app.state::<CliUpdateState>();
    let _selection = state.begin_selection()?;
    let check_app = app.clone();
    let candidate = tauri::async_runtime::spawn_blocking(move || match check(&check_app) {
        Ok(candidate) => Ok(candidate),
        Err(GuiError::VersionPinned) => Err(GuiError::VersionPinned),
        Err(error) => {
            let state = check_app.state::<CliUpdateState>();
            let _guard = state.metadata.lock().map_err(|error| {
                errors::failure("lock installation records", &error, GuiError::Install)
            })?;
            store::pending(&root(&check_app)?)?
                .filter(|candidate| candidate.ready)
                .ok_or(error)
        }
    })
    .await
    .map_err(|error| errors::failure("run installation worker", &error, GuiError::Install))??;
    if candidate.size > 0 {
        prepare_serialized(app.clone(), true).await?;
    }
    let worker = app.clone();
    tauri::async_runtime::spawn_blocking(move || store::installed(&root(&worker)?))
        .await
        .map_err(|error| errors::failure("run installation worker", &error, GuiError::Install))?
}

async fn publish_status(app: &AppHandle) -> Result<CliStatus> {
    let current = automatic::snapshot(app).await?;
    crate::codex_gui::web::publish(app, "codex-gui-cli-state", current.clone());
    Ok(current)
}

/// Only an explicitly imported package may activate during a pause.
pub(super) async fn apply_import(app: &AppHandle, version: &str) -> Result<CliStatus> {
    automatic::activate_idle(app, version, store::Activation::Import).await?;
    publish_status(app).await
}

async fn set_policy(app: &AppHandle, policy: UpdatePolicy) -> Result<CliStatus> {
    let state = app.state::<CliUpdateState>();
    let selection = state.begin_selection()?;
    let resume = policy == UpdatePolicy::Automatic;
    let worker = app.clone();
    let target = tauri::async_runtime::spawn_blocking(move || -> Result<Option<String>> {
        initialize(&worker);
        let state = worker.state::<CliUpdateState>();
        let directory = root(&worker)?;
        let _guard = state.metadata.lock().map_err(|error| {
            errors::failure("lock installation records", &error, GuiError::Install)
        })?;
        if let UpdatePolicy::Pinned { version } = &policy {
            if store::installed(&directory)?.version.as_ref() != Some(version) {
                return Ok(Some(version.clone()));
            }
        }
        store::set_policy(&directory, policy)?;
        Ok(None)
    })
    .await
    .map_err(|_| GuiError::Install)??;
    if let Some(version) = target {
        let worker = app.clone();
        let target = version.clone();
        tauri::async_runtime::spawn_blocking(move || history::prepare_exact(&worker, &target))
            .await
            .map_err(|_| GuiError::Install)??;
        if !automatic::activate_idle(app, &version, store::Activation::Pin).await? {
            return Err(GuiError::VersionBusy);
        }
    }
    let result = publish_status(app).await?;
    drop(selection);
    if resume {
        state.resume.notify_one();
    }
    Ok(result)
}

/// A pin is the only operation allowed to select an older version.
#[tauri::command]
pub(crate) async fn codex_gui_cli_set_policy(
    app: AppHandle,
    policy: UpdatePolicy,
) -> std::result::Result<CliStatus, String> {
    if matches!(&policy, UpdatePolicy::Pinned { version } if !valid_version(version)) {
        return Err(GuiError::InvalidRequest.to_string());
    }
    set_policy(&app, policy)
        .await
        .map_err(|error| error.to_string())
}
