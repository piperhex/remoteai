//! Manual cleanup owns a short-lived scan. Startup cleanup only targets old CLI packages.
use crate::codex_gui::releases::CliUpdateState;
pub(crate) use automatic::clean_old_cli;
use models::Candidate;

mod automatic;
mod files;
mod models;
mod scan;
#[cfg(test)]
mod tests;

use models::Snapshot;
pub(crate) use models::{Error, Outcome, Request, Scan};
use std::{
    collections::HashSet,
    path::Path,
    sync::Mutex,
    time::{Duration, SystemTime},
};
use tauri::{AppHandle, Manager};

const SCAN_LIFETIME: Duration = Duration::from_secs(15 * 60);

#[derive(Default)]
pub(crate) struct State(Mutex<Option<Snapshot>>);

fn scan(app: &AppHandle) -> Result<Scan, Error> {
    let state = app.state::<State>();
    let mut current = state.0.try_lock().map_err(|_| Error::Busy)?;
    let root = app.path().app_data_dir().map_err(|_| Error::Unavailable)?;
    let (candidates, groups) = app
        .state::<CliUpdateState>()
        .with_cleanup_guard(|| scan::collect(&root, &scan::Processes::read()))?;
    let scan_id = uuid::Uuid::new_v4().to_string();
    *current = Some(Snapshot {
        id: scan_id.clone(),
        created: SystemTime::now(),
        root,
        candidates,
    });
    Ok(Scan { scan_id, groups })
}

fn execute(snapshot: Snapshot, request: &Request) -> Result<Outcome, Error> {
    execute_with_processes(snapshot, request, &scan::Processes::read())
}

fn execute_with_processes(
    mut snapshot: Snapshot,
    request: &Request,
    processes: &scan::Processes,
) -> Result<Outcome, Error> {
    let selected: HashSet<_> = request.categories.iter().copied().collect();
    if selected.is_empty() || selected.len() != request.categories.len() {
        return Err(Error::InvalidSelection);
    }
    let (fresh, _) = scan::collect(&snapshot.root, processes)?;
    snapshot
        .candidates
        .retain(|item| selected.contains(&item.category));
    Ok(remove_candidates(
        &snapshot.root,
        &snapshot.candidates,
        &fresh,
    ))
}

fn remove_candidates(root: &Path, candidates: &[Candidate], fresh: &[Candidate]) -> Outcome {
    let allowed: HashSet<_> = fresh.iter().map(|item| item.path.as_path()).collect();
    let mut outcome = Outcome::default();
    let cli = root.join("codex-cli");
    // The scan lists standalone files first, then each version tree starting with its directory.
    for group in candidates.chunk_by(|_, next| next.path.parent() != Some(&cli)) {
        files::remove_group(root, group, &allowed, &mut outcome);
    }
    for item in candidates
        .iter()
        .rev()
        .filter(|item| item.directory && allowed.contains(item.path.as_path()))
    {
        files::remove_empty(root, item);
    }
    outcome
}

fn clean(app: &AppHandle, request: Request) -> Result<Outcome, Error> {
    let state = app.state::<State>();
    let mut current = state.0.try_lock().map_err(|_| Error::Busy)?;
    app.state::<CliUpdateState>()
        .with_cleanup_guard(|| execute(take_snapshot(&mut current, &request)?, &request))
}

fn valid_snapshot(scan: &Snapshot) -> bool {
    scan.created.elapsed().is_ok_and(|age| age <= SCAN_LIFETIME)
}

fn take_snapshot(current: &mut Option<Snapshot>, request: &Request) -> Result<Snapshot, Error> {
    current
        .as_ref()
        .filter(|scan| scan.id == request.scan_id && valid_snapshot(scan))
        .ok_or(Error::Expired)?;
    let selected: HashSet<_> = request.categories.iter().copied().collect();
    if selected.is_empty() || selected.len() != request.categories.len() {
        return Err(Error::InvalidSelection);
    }
    // Consume before deleting: lost responses cannot cause an uncertain request to be replayed.
    current.take().ok_or(Error::Expired)
}

#[tauri::command]
pub(crate) async fn scan_storage_cleanup(app: AppHandle) -> Result<Scan, String> {
    tauri::async_runtime::spawn_blocking(move || scan(&app))
        .await
        .map_err(|_| Error::Unavailable.to_string())?
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub(crate) async fn clean_storage_cleanup(
    app: AppHandle,
    request: Request,
) -> Result<Outcome, String> {
    tauri::async_runtime::spawn_blocking(move || clean(&app, request))
        .await
        .map_err(|_| Error::Unavailable.to_string())?
        .map_err(|error| error.to_string())
}
