//! User-requested cleanup owns a short-lived scan. No frontend paths are accepted.
mod files;
mod models;
mod scan;
#[cfg(test)]
mod tests;

pub(crate) use files::metadata as checked_metadata;
use models::Snapshot;
pub(crate) use models::{Error, Outcome, Request, Scan};
use std::{
    collections::HashSet,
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
    let (candidates, groups) =
        crate::codex_gui::releases::updates::with_cleanup_guard(app, || {
            scan::collect(&root, &scan::Processes::read())
        })?;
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
    snapshot: Snapshot,
    request: &Request,
    processes: &scan::Processes,
) -> Result<Outcome, Error> {
    let selected: HashSet<_> = request.categories.iter().copied().collect();
    if selected.is_empty() || selected.len() != request.categories.len() {
        return Err(Error::InvalidSelection);
    }
    let (fresh, _) = scan::collect(&snapshot.root, processes)?;
    let allowed: HashSet<_> = fresh.iter().map(|item| &item.path).collect();
    let mut outcome = Outcome::default();
    let candidates: Vec<_> = snapshot
        .candidates
        .iter()
        .filter(|item| selected.contains(&item.category))
        .collect();
    for item in candidates.iter().filter(|item| !item.directory) {
        if !allowed.contains(&item.path) {
            outcome.skipped_files += 1;
            continue;
        }
        files::remove(&snapshot.root, item, &mut outcome);
    }
    for item in candidates
        .iter()
        .rev()
        .filter(|item| item.directory && allowed.contains(&item.path))
    {
        files::remove_empty(&snapshot.root, item);
    }
    Ok(outcome)
}

fn clean(app: &AppHandle, request: Request) -> Result<Outcome, Error> {
    let state = app.state::<State>();
    let mut current = state.0.try_lock().map_err(|_| Error::Busy)?;
    crate::codex_gui::releases::updates::with_cleanup_guard(app, || {
        execute(take_snapshot(&mut current, &request)?, &request)
    })
}

fn take_snapshot(current: &mut Option<Snapshot>, request: &Request) -> Result<Snapshot, Error> {
    current
        .as_ref()
        .filter(|scan| {
            scan.id == request.scan_id
                && scan.created.elapsed().is_ok_and(|age| age <= SCAN_LIFETIME)
        })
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
