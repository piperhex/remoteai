//! Upgrade enabled installations without holding the settings guard during downloads.
use super::{
    install, package, platform, progress::Report, state, ComputerError, Result, CHANGES, VERSION,
};
use std::path::Path;
use tauri::Manager;
use uuid::Uuid;

/// Preselect one automatic upgrade's identifier so startup consent can proceed during a download.
/// The plan lives only in this app. An explicit reinstall, disable or revocation rotates independently.
struct PlannedUpgrade {
    home_id: String,
    current: String,
    next: Uuid,
}

impl PlannedUpgrade {
    fn generation_for(&self, record: &state::Record) -> Option<Uuid> {
        (record.generation == self.current && state::home_id(&record.home) == self.home_id)
            .then_some(self.next)
    }
}

/// The caller holds CHANGES so an upgrade cannot commit between reading and reserving its generation.
#[cfg(windows)]
pub(super) fn reserve_generation(app: &tauri::AppHandle, record: &state::Record) -> Result<Uuid> {
    let next = Uuid::new_v4();
    app.manage(PlannedUpgrade {
        home_id: state::home_id(&record.home),
        current: record.generation.clone(),
        next,
    })
    .then_some(next)
    .ok_or(ComputerError::Storage)
}

/// Called only by desktop startup; never starts a driver or requests OS permissions.
pub(crate) fn start(app: tauri::AppHandle) {
    tauri::async_runtime::spawn_blocking(move || {
        if platform::asset().is_err() {
            return;
        }
        if let Err(error) = upgrade_installed(&app) {
            eprintln!("Computer-use automatic upgrade failed: {error}");
        }
    });
}

fn upgrade_installed(app: &tauri::AppHandle) -> Result<()> {
    let root = super::root()?;
    for home in state::installed_homes(&root)? {
        if let Err(error) = ensure_enabled(app, &root, &home, &|_| {}, || {}) {
            eprintln!("Could not upgrade an enabled computer-use installation: {error}");
        }
    }
    Ok(())
}

pub(super) fn ensure_enabled(
    app: &tauri::AppHandle,
    root: &Path,
    home: &Path,
    report: Report<'_>,
    installing: impl FnOnce(),
) -> Result<()> {
    let planned =
        |record: &state::Record| app.try_state::<PlannedUpgrade>()?.generation_for(record);
    upgrade_with(root, home, planned, || {
        installing();
        package::ensure(app, root, report)
    })
}

fn upgrade_with(
    root: &Path,
    home: &Path,
    planned: impl FnOnce(&state::Record) -> Option<Uuid>,
    prepare: impl FnOnce() -> Result<()>,
) -> Result<()> {
    let candidate = {
        let _guard = CHANGES.lock().map_err(|_| ComputerError::Storage)?;
        candidate(root, home)?
    };
    let Some(record) = candidate else {
        return Ok(());
    };
    // Download failure leaves the user's enabled choice, configuration and generation
    // intact. Startup or the next GUI connection can retry without manual repair.
    prepare()?;
    let _guard = CHANGES.lock().map_err(|_| ComputerError::Storage)?;
    // Read the user's latest preference. It can change while the package is downloading.
    let Some(mut current) = state::read(root, &state::home_id(home))?.filter(|current| {
        current.enabled && current.generation == record.generation && home.is_dir()
    }) else {
        return Ok(());
    };
    if !package::present(root)? {
        return Err(ComputerError::Integrity);
    }
    current.generation = planned(&current).unwrap_or_else(Uuid::new_v4).to_string();
    install::upgrade(root, current)
}

fn candidate(root: &Path, home: &Path) -> Result<Option<state::Record>> {
    let Some(record) = state::read(root, &state::home_id(home))? else {
        return Ok(None);
    };
    // Do not recreate a Home the user has deleted.
    if !record.enabled || !home.is_dir() {
        return Ok(None);
    }
    if record.version == VERSION && package::present(root)? {
        install::refresh_installed(root, home)?;
        return Ok(None);
    }
    Ok(Some(record))
}

#[cfg(test)]
#[path = "upgrade_tests.rs"]
mod tests;
