use super::models::VersionPolicy;
use super::{
    remove_candidates, scan, valid_snapshot, Candidate, CliUpdateState, Error, Outcome, State,
};
use std::path::Path;
use tauri::{AppHandle, Manager};

/// Run between update cycles, after the updater releases its download lock.
pub(crate) async fn clean_old_cli(app: &AppHandle) -> Result<Outcome, Error> {
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let root = app.path().app_data_dir().map_err(|_| Error::Unavailable)?;
        clean(&root, &app.state::<State>(), &app.state::<CliUpdateState>())
    })
    .await
    .map_err(|_| Error::Unavailable)?
}

pub(super) fn clean(
    root: &Path,
    state: &State,
    updates: &CliUpdateState,
) -> Result<Outcome, Error> {
    let manual = state.0.try_lock().map_err(|_| Error::Busy)?;
    if manual.as_ref().is_some_and(valid_snapshot) {
        return Err(Error::Busy);
    }
    updates.with_cleanup_guard(|| {
        let candidates = candidates_for_cleanup(root)?;
        if candidates.is_empty() {
            return Ok(Outcome::default());
        }
        // Recheck active processes and package contents immediately before removal.
        let fresh = candidates_for_cleanup(root)?;
        Ok(remove_candidates(root, &candidates, &fresh))
    })
}

fn candidates_for_cleanup(root: &Path) -> Result<Vec<Candidate>, Error> {
    let policy = VersionPolicy::Automatic;
    let versions = scan::old_versions(root, policy)?;
    if versions.is_empty() {
        return Ok(Vec::new());
    }
    let (items, _) = scan::collect_versions(root, versions, &scan::Processes::read(), policy)?;
    Ok(items)
}
