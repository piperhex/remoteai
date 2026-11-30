//! Short-lived continuations keep each filesystem scan off the UI thread and within one request budget.
use super::{GuiError, Result, SearchState};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{Mutex, MutexGuard, OnceLock},
    time::{Duration, Instant},
};

const MAX_SESSIONS: usize = 16;
const IDLE_TIMEOUT: Duration = Duration::from_secs(30);

struct Session {
    root: PathBuf,
    query: String,
    touched: Instant,
    state: SearchState,
}

fn sessions() -> Result<MutexGuard<'static, HashMap<String, Session>>> {
    static SESSIONS: OnceLock<Mutex<HashMap<String, Session>>> = OnceLock::new();
    let mut sessions = SESSIONS
        .get_or_init(Mutex::default)
        .lock()
        .map_err(|_| GuiError::ProjectFiles)?;
    sessions.retain(|_, session| session.touched.elapsed() < IDLE_TIMEOUT);
    Ok(sessions)
}

pub(super) fn take(cursor: &str, root: &Path, query: &str) -> Result<SearchState> {
    let mut sessions = sessions()?;
    let session = sessions.get(cursor).ok_or(GuiError::ProjectFiles)?;
    if session.root != root || session.query != query {
        return Err(GuiError::ProjectFiles);
    }
    sessions
        .remove(cursor)
        .map(|session| session.state)
        .ok_or(GuiError::ProjectFiles)
}

pub(super) fn store(
    root: PathBuf,
    query: String,
    state: SearchState,
    cursor: Option<&str>,
) -> Result<String> {
    let cursor = cursor
        .map(str::to_owned)
        .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    let mut sessions = sessions()?;
    if sessions.len() >= MAX_SESSIONS {
        if let Some(oldest) = sessions
            .iter()
            .min_by_key(|(_, session)| session.touched)
            .map(|(key, _)| key.clone())
        {
            sessions.remove(&oldest);
        }
    }
    sessions.insert(
        cursor.clone(),
        Session {
            root,
            query,
            state,
            touched: Instant::now(),
        },
    );
    Ok(cursor)
}
