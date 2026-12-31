use serde::{Deserialize, Serialize};
use std::{
    collections::HashSet,
    fs,
    path::Path,
    sync::{Arc, Mutex},
};
use tauri::{AppHandle, Manager, Runtime};

const FILE_NAME: &str = "codex-gui-account.json";
const CHANGED_EVENT: &str = "codex-gui-account-changed";
static SELECTION_LOCK: Mutex<()> = Mutex::new(());

#[derive(Debug, thiserror::Error)]
pub(crate) enum SelectionError {
    #[error("暂时无法读取 Codex GUI 账户，请稍后重试。")]
    Storage,
    #[error("此账户已不可用，请重新选择。")]
    Unavailable,
}

/// GUI routing is persisted separately from the account manager's active target.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", content = "id", rename_all = "camelCase")]
pub(crate) enum GuiAccountSelection {
    #[default]
    None,
    Account(String),
    Provider(String),
    Aggregate(String),
}

/// The revision also changes for a manual re-selection of the same account (A → B → A).
#[derive(Clone, Debug, Serialize, Deserialize)]
pub(crate) struct SelectionSnapshot {
    #[serde(flatten)]
    pub(crate) selection: GuiAccountSelection,
    #[serde(default)]
    pub(crate) revision: u64,
}

impl GuiAccountSelection {
    /// Adapt a disposable summary snapshot; never persist it as the manager's state.
    pub(crate) fn apply_to_summary(&self, state: &mut crate::models::ManagerStateFile) {
        state.active_account_id = None;
        state.active_provider_id = None;
        state.active_provider_group = None;
        state.concurrent_account_routing_enabled = false;
        match self {
            Self::Account(id) => state.active_account_id = Some(id.clone()),
            Self::Provider(id) => state.active_provider_id = Some(id.clone()),
            Self::Aggregate(id) => {
                state.active_provider_id = Some(crate::aggregate_api::active_id(id))
            }
            Self::None => {}
        }
    }
}

fn read_or_initialize(
    path: &Path,
    initial: impl FnOnce() -> Result<GuiAccountSelection, SelectionError>,
) -> Result<SelectionSnapshot, SelectionError> {
    match fs::read(path) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(|_| SelectionError::Storage),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            let selection = initial()?;
            save(path, &selection)
        }
        Err(_) => Err(SelectionError::Storage),
    }
}

fn save(path: &Path, selection: &GuiAccountSelection) -> Result<SelectionSnapshot, SelectionError> {
    replace_selection(path, selection).map(|(current, _)| current)
}

fn replace_selection(
    path: &Path,
    selection: &GuiAccountSelection,
) -> Result<(SelectionSnapshot, Option<GuiAccountSelection>), SelectionError> {
    let previous = match fs::read(path) {
        Ok(bytes) => Some(
            serde_json::from_slice::<SelectionSnapshot>(&bytes)
                .map_err(|_| SelectionError::Storage)?,
        ),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
        Err(_) => return Err(SelectionError::Storage),
    };
    let revision = previous.as_ref().map_or(0, |old| old.revision);
    let snapshot = SelectionSnapshot {
        selection: selection.clone(),
        revision: revision.checked_add(1).ok_or(SelectionError::Storage)?,
    };
    let value = serde_json::to_value(&snapshot).map_err(|_| SelectionError::Storage)?;
    crate::storage::write_json_atomic(path, &value).map_err(|_| SelectionError::Storage)?;
    Ok((snapshot, previous.map(|old| old.selection)))
}

/// A direct manual switch can invalidate a GUI draft between validation and
/// dispatch. Keep only names, scoped to this host and the new selection revision.
#[derive(Default)]
pub(super) struct PreviousCatalog(Mutex<Option<Catalog>>);

struct Catalog {
    revision: u64,
    names: Arc<HashSet<String>>,
}

impl PreviousCatalog {
    fn update(
        &self,
        root: &Path,
        previous: Option<GuiAccountSelection>,
        current: &SelectionSnapshot,
    ) {
        let Some(GuiAccountSelection::Provider(id)) = previous else {
            return;
        };
        if !crate::antigravity_accounts::is_id(&id)
            || !matches!(
                current.selection,
                GuiAccountSelection::Provider(_) | GuiAccountSelection::Aggregate(_)
            )
        {
            return;
        }
        // A deleted login supplies no evidence of a stale draft. Never prevent
        // the user from switching away from it or guess from a model prefix.
        let Ok(names) = crate::antigravity_accounts::catalog_names(root, &id) else {
            return;
        };
        if let Ok(mut catalog) = self.0.lock() {
            *catalog = Some(Catalog {
                revision: current.revision,
                names: Arc::new(names),
            });
        }
    }
}

pub(crate) fn previous_managed_model<'a, R: Runtime>(
    app: &AppHandle<R>,
    revision: u64,
    requested: impl FnOnce() -> Option<&'a str>,
) -> Option<&'a str> {
    let state = app.try_state::<super::GuiState>()?;
    // Parsing the request can be expensive for image attachments. Release the
    // catalog lock first and skip parsing entirely for unrelated selections.
    let names = state
        .previous_catalog
        .0
        .lock()
        .ok()?
        .as_ref()
        .filter(|catalog| catalog.revision == revision)
        .map(|catalog| Arc::clone(&catalog.names))?;
    requested()
        .map(str::trim)
        .filter(|name| names.contains(*name))
}

/// Copy the previous selection once, then ignore changes to the shared switch state.
pub(crate) fn read<R: Runtime>(app: &AppHandle<R>) -> Result<GuiAccountSelection, SelectionError> {
    snapshot(app).map(|snapshot| snapshot.selection)
}

pub(crate) fn snapshot<R: Runtime>(
    app: &AppHandle<R>,
) -> Result<SelectionSnapshot, SelectionError> {
    let _guard = SELECTION_LOCK.lock().map_err(|_| SelectionError::Storage)?;
    snapshot_unlocked(app)
}

/// Forget a deleted managed account only if Agent Hub is still using that provider.
/// Do not initialize an unopened workspace from the external route during cleanup.
pub(crate) fn clear_removed_provider<R: Runtime>(
    app: &AppHandle<R>,
    id: &str,
) -> Result<(), SelectionError> {
    let _guard = SELECTION_LOCK.lock().map_err(|_| SelectionError::Storage)?;
    let path = app
        .path()
        .app_data_dir()
        .map_err(|_| SelectionError::Storage)?
        .join(FILE_NAME);
    if !path.try_exists().map_err(|_| SelectionError::Storage)? {
        return Ok(());
    }
    let current = snapshot_unlocked(app)?;
    if matches!(&current.selection, GuiAccountSelection::Provider(selected) if selected == id) {
        expire_model_cache(app)?;
        let updated = save(&path, &GuiAccountSelection::None)?;
        publish_selection(app, &updated);
    }
    Ok(())
}

/// Refresh cached capabilities after aggregate edits, clearing a deleted or unavailable selection.
pub(crate) fn refresh_aggregate_selection<R: Runtime>(
    app: &AppHandle<R>,
) -> Result<(), SelectionError> {
    let current = snapshot(app)?;
    if !matches!(current.selection, GuiAccountSelection::Aggregate(_)) {
        return Ok(());
    }
    let next = match validate(app, &current.selection) {
        Ok(()) => current.selection,
        Err(SelectionError::Unavailable) => GuiAccountSelection::None,
        Err(error) => return Err(error),
    };
    compare_and_switch(app, current.revision, &next)?;
    Ok(())
}

fn snapshot_unlocked<R: Runtime>(app: &AppHandle<R>) -> Result<SelectionSnapshot, SelectionError> {
    let root = app
        .path()
        .app_data_dir()
        .map_err(|_| SelectionError::Storage)?;
    read_or_initialize(&root.join(FILE_NAME), || {
        let paths = crate::storage::resolve_paths(app).map_err(|_| SelectionError::Storage)?;
        let state = crate::storage::try_read_state(&paths).map_err(|_| SelectionError::Storage)?;
        Ok(
            if let Some(id) = state
                .active_provider_id
                .filter(|id| !crate::aggregate_api::is_active_id(id))
            {
                GuiAccountSelection::Provider(id)
            } else if let Some(id) = state.active_account_id {
                GuiAccountSelection::Account(id)
            } else {
                GuiAccountSelection::None
            },
        )
    })
}

/// Automatic decisions can update GUI selection only while their starting revision is current.
pub(crate) fn compare_and_switch<R: Runtime>(
    app: &AppHandle<R>,
    expected: u64,
    selection: &GuiAccountSelection,
) -> Result<Option<SelectionSnapshot>, SelectionError> {
    with_current(app, expected, || {
        let root = app
            .path()
            .app_data_dir()
            .map_err(|_| SelectionError::Storage)?;
        expire_model_cache(app)?;
        let updated = save(&root.join(FILE_NAME), selection)?;
        publish_selection(app, &updated);
        Ok(updated)
    })?
    .transpose()
}

/// Guards only a short state update; callers must complete network work before entering.
pub(crate) fn with_current<R: Runtime, T>(
    app: &AppHandle<R>,
    expected: u64,
    apply: impl FnOnce() -> T,
) -> Result<Option<T>, SelectionError> {
    let _guard = SELECTION_LOCK.lock().map_err(|_| SelectionError::Storage)?;
    let current = snapshot_unlocked(app)?;
    Ok((current.revision == expected).then(apply))
}

fn validate<R: Runtime>(
    app: &AppHandle<R>,
    selection: &GuiAccountSelection,
) -> Result<(), SelectionError> {
    let paths = crate::storage::resolve_paths(app).map_err(|_| SelectionError::Storage)?;
    match selection {
        GuiAccountSelection::Account(id) => {
            // Resolve IDs from the managed catalog before constructing any credential path.
            let accounts = crate::commands::list_accounts_blocking(app.clone())
                .map_err(|_| SelectionError::Storage)?;
            if !accounts
                .iter()
                .any(|account| account.id == *id && account.local_proxy_compatible)
            {
                return Err(SelectionError::Unavailable);
            }
            crate::commands::load_validated_managed_auth(&paths, id)
                .map_err(|_| SelectionError::Unavailable)?;
        }
        GuiAccountSelection::Provider(id) => {
            let providers = crate::providers::list_providers_blocking(app.clone())
                .map_err(|_| SelectionError::Storage)?;
            if !providers.iter().any(|provider| provider.id == *id) {
                return Err(SelectionError::Unavailable);
            }
            let provider = crate::providers::read_provider(&paths, id)
                .map_err(|_| SelectionError::Unavailable)?;
            crate::providers::ensure_not_local_proxy_base_url(&provider.base_url)
                .map_err(|_| SelectionError::Unavailable)?;
        }
        GuiAccountSelection::Aggregate(id) => {
            let config = crate::aggregate_api::read_config(&paths, id)
                .map_err(|_| SelectionError::Unavailable)?;
            if !config.enabled {
                return Err(SelectionError::Unavailable);
            }
            let profiles = crate::aggregate_api::member_profiles(&paths, &config)
                .map_err(|_| SelectionError::Unavailable)?;
            for profile in profiles {
                crate::providers::ensure_not_local_proxy_base_url(&profile.base_url)
                    .map_err(|_| SelectionError::Unavailable)?;
            }
        }
        GuiAccountSelection::None => return Err(SelectionError::Unavailable),
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn codex_gui_account_selection(
    app: AppHandle,
) -> Result<GuiAccountSelection, String> {
    tauri::async_runtime::spawn_blocking(move || read(&app))
        .await
        .map_err(|_| SelectionError::Storage.to_string())?
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub(crate) async fn codex_gui_switch_account(
    app: AppHandle,
    selection: GuiAccountSelection,
) -> Result<SelectionSnapshot, String> {
    tauri::async_runtime::spawn_blocking(move || switch_and_snapshot(&app, selection))
        .await
        .map_err(|_| SelectionError::Storage.to_string())?
        .map_err(|error| error.to_string())
}

/// Switch only GUI routing. Call from a blocking worker or the remote control thread.
pub(crate) fn switch_account<R: Runtime>(
    app: &AppHandle<R>,
    selection: GuiAccountSelection,
) -> Result<GuiAccountSelection, SelectionError> {
    switch_and_snapshot(app, selection).map(|snapshot| snapshot.selection)
}

fn switch_and_snapshot<R: Runtime>(
    app: &AppHandle<R>,
    selection: GuiAccountSelection,
) -> Result<SelectionSnapshot, SelectionError> {
    let managed = match &selection {
        GuiAccountSelection::Provider(id) if crate::antigravity_accounts::is_id(id) => {
            let paths = crate::storage::resolve_paths(app).map_err(|_| SelectionError::Storage)?;
            Some((paths, id))
        }
        _ => {
            validate(app, &selection)?;
            None
        }
    };
    let root = app
        .path()
        .app_data_dir()
        .map_err(|_| SelectionError::Storage)?;
    let _guard = SELECTION_LOCK.lock().map_err(|_| SelectionError::Storage)?;
    // Read just this managed profile under the same lock used by clear_removed_provider.
    // A selection started before deletion must never restore a login already removed.
    if let Some((paths, id)) = managed {
        let profile = crate::antigravity_accounts::provider(&paths, id)
            .map_err(|_| SelectionError::Unavailable)?;
        crate::providers::ensure_not_local_proxy_base_url(&profile.base_url)
            .map_err(|_| SelectionError::Unavailable)?;
    }
    expire_model_cache(app)?;
    let (updated, previous) = replace_selection(&root.join(FILE_NAME), &selection)?;
    if let Some(state) = app.try_state::<super::GuiState>() {
        state.previous_catalog.update(&root, previous, &updated);
    }
    publish_selection(app, &updated);
    Ok(updated)
}

fn publish_selection<R: Runtime>(app: &AppHandle<R>, selection: &SelectionSnapshot) {
    if let Some(state) = app.try_state::<super::GuiState>() {
        state.official_catalog.cancel_all();
    }
    super::web::publish(app, CHANGED_EVENT, selection);
}

/// Do not restore a previous account's cache while a switch or catalog write is in progress.
/// This is best effort. A missing or locked CLI cache is safe to refresh on reconnect.
pub(super) fn expire_image_capabilities(home: &Path) {
    if let Ok(_guard) = SELECTION_LOCK.lock() {
        let _ = super::model_catalog_cache::expire(home);
    }
}

fn expire_model_cache<R: Runtime>(app: &AppHandle<R>) -> Result<(), SelectionError> {
    let home = crate::codex_home::gui_home(app).map_err(|_| SelectionError::Storage)?;
    super::home::clear_model_cache(&home).map_err(|_| SelectionError::Storage)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn summary_uses_gui_selection_without_shared_groups_or_concurrent_accounts() {
        let shared = crate::models::ManagerStateFile {
            active_account_id: Some("shared-account".into()),
            active_provider_id: Some("shared-provider".into()),
            active_provider_group: Some("shared-group".into()),
            concurrent_account_routing_enabled: true,
            ..Default::default()
        };
        let mut summary = shared.clone();
        GuiAccountSelection::Account("gui".into()).apply_to_summary(&mut summary);
        assert_eq!(summary.active_account_id.as_deref(), Some("gui"));
        assert!(summary.active_provider_id.is_none());
        assert!(summary.active_provider_group.is_none());
        assert!(!summary.concurrent_account_routing_enabled);
        GuiAccountSelection::Provider("gui-provider".into()).apply_to_summary(&mut summary);
        assert!(summary.active_account_id.is_none());
        assert_eq!(summary.active_provider_id.as_deref(), Some("gui-provider"));
        assert_eq!(shared.active_account_id.as_deref(), Some("shared-account"));
        assert!(shared.concurrent_account_routing_enabled);
    }

    #[test]
    fn selection_survives_shared_switches_and_restart() {
        let root = std::env::temp_dir().join(format!("gui-selection-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&root).unwrap();
        let path = root.join(FILE_NAME);
        let first = GuiAccountSelection::Account("first".into());
        assert_eq!(
            read_or_initialize(&path, || Ok(first.clone()))
                .unwrap()
                .selection,
            first
        );
        let second = GuiAccountSelection::Provider("second".into());
        save(&path, &second).unwrap();
        assert_eq!(
            read_or_initialize(&path, || panic!("must not read shared state"))
                .unwrap()
                .selection,
            second
        );
        fs::write(&path, "broken").unwrap();
        assert!(read_or_initialize(&path, || Ok(first)).is_err());
        fs::remove_file(path).unwrap();
        fs::remove_dir(root).unwrap();
    }
}
