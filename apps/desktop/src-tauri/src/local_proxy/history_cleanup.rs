//! Explicit, one-use cleanup of finished proxy conversations. No paths or thread IDs
//! are accepted from the client. The ordinary file cleaner never selects this data.
use super::{
    ensure_proxy_history, history_persistence, proxy_sessions, ProxyHistoryError,
    ProxyHistoryResult, ProxyHistoryStore, ProxySessionState, PROXY_HISTORY,
};
use crate::storage_cleanup::{checked_metadata, Error};
use rusqlite::{params, Connection, OpenFlags};
use serde::{Deserialize, Serialize};
use std::{
    path::{Path, PathBuf},
    sync::{Mutex, MutexGuard},
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager, Runtime};

const SCAN_LIFETIME: Duration = Duration::from_secs(15 * 60);
static COMMIT: Mutex<()> = Mutex::new(());

/// Only serialize registration with the final commit, never with the scan, payload
/// rewrite, or compaction. Existing streaming responses do not take this lock.
pub(super) fn admit_request() -> MutexGuard<'static, ()> {
    COMMIT.lock().unwrap_or_else(|error| error.into_inner())
}

#[derive(Default)]
pub(crate) struct State(Mutex<Option<Snapshot>>);

struct Snapshot {
    id: String,
    created: Instant,
    root: PathBuf,
    targets: Vec<Target>,
}

struct Target {
    id: String,
    count: u64,
    hidden: bool,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Scan {
    pub scan_id: String,
    pub bytes: u64,
    pub visible: usize,
    pub hidden: usize,
    pub active: usize,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Request {
    pub scan_id: String,
    #[serde(default)]
    pub permanent: bool,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Outcome {
    pub cleaned: usize,
    pub skipped: usize,
    pub failed: usize,
    pub freed_bytes: u64,
    pub maintenance_failed: bool,
    pub attachments_pending: bool,
}

fn db_bytes(root: &Path) -> Result<u64, Error> {
    let app_data = root.parent().ok_or(Error::Unavailable)?;
    let db = checked_metadata(app_data, &root.join("history.sqlite3"))?;
    let wal = root.join("history.sqlite3-wal");
    let extra = if wal.try_exists().map_err(|_| Error::Unavailable)? {
        checked_metadata(app_data, &wal)?.len()
    } else {
        0
    };
    Ok(db.len().saturating_add(extra))
}

fn is_current(session: &ProxySessionState, target: &Target) -> bool {
    session.active_requests == 0
        && session.request_count == target.count
        && (session.visible_requests() == 0) == target.hidden
}

// A scan must not initialize the proxy writer, migrate a legacy database,
// mark interrupted requests, or prune images before the user confirms.
fn candidates(root: &Path) -> rusqlite::Result<Vec<Target>> {
    let connection = Connection::open_with_flags(
        root.join("history.sqlite3"),
        OpenFlags::SQLITE_OPEN_READ_ONLY,
    )?;
    let mut query = connection.prepare(
        "SELECT id, json_extract(metadata,'$.request_count'),
            COALESCE(json_extract(metadata,'$.deleted_through'), 0) FROM sessions",
    )?;
    let rows = query.query_map([], |row| {
        let count: u64 = row.get(1)?;
        Ok(Target {
            id: row.get(0)?,
            count,
            hidden: row.get::<_, u64>(2)? >= count,
        })
    })?;
    rows.collect()
}

pub(super) fn scan(state: &State, root: &Path) -> Result<Scan, Error> {
    let mut slot = state.0.try_lock().map_err(|_| Error::Busy)?;
    *slot = None;
    if !database_exists(root)? {
        return Ok(Scan::default());
    }
    let id = uuid::Uuid::new_v4().to_string();
    let bytes = db_bytes(root)?;
    let stored = candidates(root).map_err(|_| Error::Unavailable)?;
    let sessions = proxy_sessions().lock().map_err(|_| Error::Unavailable)?;
    let mut targets = Vec::new();
    let mut active = 0;
    let mut hidden = 0;
    for target in stored {
        // On a cold start the memory registry may still be empty.
        if sessions
            .get(&target.id)
            .is_some_and(|current| !is_current(current, &target))
        {
            active += 1;
            continue;
        }
        hidden += usize::from(target.hidden);
        targets.push(target);
    }
    drop(sessions);
    let visible = targets.len() - hidden;
    *slot = Some(Snapshot {
        id: id.clone(),
        created: Instant::now(),
        root: root.to_owned(),
        targets,
    });
    Ok(Scan {
        scan_id: id,
        bytes,
        visible,
        hidden,
        active,
    })
}

fn clean_session(
    store: &ProxyHistoryStore,
    target: &Target,
    permanent: bool,
) -> ProxyHistoryResult<bool> {
    // Writers take this same lock before taking their snapshot. An old queued
    // notification can only see the cleared state after the transaction commits.
    let mut connection = store
        .connection
        .lock()
        .map_err(|_| ProxyHistoryError::Lock)?;
    let current = || -> ProxyHistoryResult<bool> {
        let sessions = proxy_sessions()
            .lock()
            .map_err(|_| ProxyHistoryError::Lock)?;
        Ok(sessions
            .get(&target.id)
            .is_some_and(|session| is_current(session, target)))
    };
    if !current()? {
        return Ok(false);
    }
    let tx = connection.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    let unchanged: bool = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM sessions WHERE id=?1 AND json_extract(metadata,'$.request_count')=?2)
          AND NOT EXISTS(SELECT 1 FROM requests WHERE session_id=?1
            AND (request_id>?2 OR (finished=0 AND interrupted=0)))",
        params![target.id, target.count], |row| row.get(0),
    )?;
    if !unchanged {
        return Ok(false);
    }
    if permanent {
        // Foreign keys cascade to requests and attachment references, never to other sessions.
        tx.execute("DELETE FROM sessions WHERE id=?1", [&target.id])?;
    } else {
        tx.execute(
            "UPDATE requests SET deleted=1, header_snapshot=NULL,
               content=json_set(content,'$.conversation',NULL,'$.response',NULL)
             WHERE session_id=?1 AND deleted=0",
            [&target.id],
        )?;
        tx.execute(
            "UPDATE sessions SET metadata=json_set(metadata,'$.deleted_through',?2) WHERE id=?1",
            params![target.id, target.count],
        )?;
    }
    let admission = admit_request();
    if !current()? {
        return Ok(false);
    }
    tx.commit()?;
    let mut sessions = proxy_sessions()
        .lock()
        .map_err(|_| ProxyHistoryError::Lock)?;
    // Deallocating hundreds of large payloads can take time. Do it outside the
    // registry and admission locks so streaming and new requests can continue.
    let mut discarded = Vec::new();
    let removed = if permanent {
        sessions.remove(&target.id)
    } else if let Some(session) = sessions.get_mut(&target.id) {
        session.deleted_through = target.count;
        for request in &mut session.requests {
            discarded.push((
                request.conversation.take(),
                request.response.take(),
                request.header_details.take(),
            ));
        }
        None
    } else {
        None
    };
    drop(sessions);
    drop(admission);
    drop(connection);
    drop((removed, discarded));
    Ok(true)
}

pub(super) fn prune_attachments(
    store: &ProxyHistoryStore,
    from_worker: bool,
) -> ProxyHistoryResult<bool> {
    let connection = store
        .connection
        .lock()
        .map_err(|_| ProxyHistoryError::Lock)?;
    let pending = history_persistence::with_writer(|writer| {
        writer
            .map(|writer| writer.defer_pruning_if_busy(from_worker))
            .transpose()
    })
    .map_err(|_| ProxyHistoryError::Lock)?
    .unwrap_or(false);
    if !pending {
        store.prune_attachments_locked(&connection)?;
    }
    Ok(pending)
}

fn compact(store: &ProxyHistoryStore) -> ProxyHistoryResult<()> {
    let connection = store
        .connection
        .lock()
        .map_err(|_| ProxyHistoryError::Lock)?;
    let checkpoint = |db: &Connection| -> ProxyHistoryResult<()> {
        let busy: bool = db.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |row| row.get(0))?;
        if busy {
            return Err(ProxyHistoryError::Lock);
        }
        Ok(())
    };
    checkpoint(&connection)?;
    connection.execute_batch("VACUUM")?;
    checkpoint(&connection)
}

pub(super) fn clean<'a>(
    state: &State,
    root: &Path,
    request: Request,
    open: impl FnOnce() -> Result<&'a ProxyHistoryStore, Error>,
) -> Result<Outcome, Error> {
    let mut slot = state.0.try_lock().map_err(|_| Error::Busy)?;
    let plan = slot
        .as_ref()
        .filter(|plan| {
            plan.id == request.scan_id
                && plan.root == root
                && plan.created.elapsed() <= SCAN_LIFETIME
        })
        .ok_or(Error::Expired)?;
    if !plan
        .targets
        .iter()
        .any(|item| request.permanent || !item.hidden)
    {
        return Err(Error::InvalidSelection);
    }
    let plan = slot.take().ok_or(Error::Expired)?;
    if !database_exists(root)? {
        return Err(Error::Expired);
    }
    let store = open()?;
    if store.attachments != root.join("attachments") {
        return Err(Error::Unavailable);
    }
    let before = db_bytes(root)?;
    history_persistence::with_writer(|writer| {
        writer
            .map(|writer| writer.flush(Duration::from_secs(5)))
            .transpose()
    })
    .map_err(|_| Error::Busy)?;
    let mut result = Outcome::default();
    for target in plan
        .targets
        .iter()
        .filter(|item| request.permanent || !item.hidden)
    {
        match clean_session(store, target, request.permanent) {
            Ok(true) => result.cleaned += 1,
            Ok(false) => result.skipped += 1,
            Err(_) => result.failed += 1,
        }
    }
    if result.cleaned > 0 {
        if request.permanent {
            match prune_attachments(store, false) {
                Ok(pending) => result.attachments_pending = pending,
                Err(_) => result.maintenance_failed = true,
            }
        }
        result.maintenance_failed |= compact(store).is_err();
        result.freed_bytes = before.saturating_sub(db_bytes(root).unwrap_or(before));
    }
    Ok(result)
}

fn database_exists(root: &Path) -> Result<bool, Error> {
    let parent = root.parent().ok_or(Error::Unavailable)?;
    let mut exists = false;
    for name in [
        "",
        "attachments",
        "history.sqlite3",
        "history.sqlite3-wal",
        "history.sqlite3-shm",
    ] {
        let path = if name.is_empty() {
            root.to_owned()
        } else {
            root.join(name)
        };
        match std::fs::symlink_metadata(&path) {
            Ok(_) => {
                let metadata = checked_metadata(parent, &path)?;
                if name == "history.sqlite3" {
                    if !metadata.is_file() {
                        return Err(Error::Unavailable);
                    }
                    exists = true;
                }
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(_) => return Err(Error::Unavailable),
        }
    }
    Ok(exists)
}

fn history_root<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, Error> {
    app.path()
        .app_data_dir()
        .map(|root| root.join("proxy-history"))
        .map_err(|_| Error::Unavailable)
}

#[tauri::command]
pub(crate) async fn scan_proxy_history_cleanup<R: Runtime + 'static>(
    app: AppHandle<R>,
) -> Result<Scan, String> {
    tauri::async_runtime::spawn_blocking(move || scan(&app.state::<State>(), &history_root(&app)?))
        .await
        .map_err(|_| Error::Unavailable.to_string())?
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub(crate) async fn clean_proxy_history<R: Runtime + 'static>(
    app: AppHandle<R>,
    request: Request,
) -> Result<Outcome, String> {
    tauri::async_runtime::spawn_blocking(move || {
        clean(&app.state::<State>(), &history_root(&app)?, request, || {
            ensure_proxy_history(&app).map_err(|_| Error::Unavailable)?;
            PROXY_HISTORY
                .get()
                .map(|store| store.as_ref())
                .ok_or(Error::Unavailable)
        })
    })
    .await
    .map_err(|_| Error::Unavailable.to_string())?
    .map_err(|error| error.to_string())
}
