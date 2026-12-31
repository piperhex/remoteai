//! Keep Chrome's native messaging lease across separate calls from one project helper.
//! Leases are isolated by Home and helper, never shared with ordinary local MCP clients.
use super::{bridge_root, config, install, mcp, sessions::ClientSessions, BrowserError};
use serde_json::Value;
use std::{
    collections::HashMap,
    path::Path,
    sync::{Arc, Mutex, OnceLock},
    time::{Duration, Instant},
};
use uuid::Uuid;

const MAX_SESSIONS: usize = 32;
const IDLE: Duration = Duration::from_secs(30 * 60);
type Lease = Arc<Mutex<ClientSessions>>;
type Key = (String, Uuid);
type Sessions = Mutex<HashMap<Key, (Instant, Lease)>>;

fn sessions() -> &'static Sessions {
    static SESSIONS: OnceLock<Sessions> = OnceLock::new();
    SESSIONS.get_or_init(Sessions::default)
}

fn acquire(key: &Key) -> super::Result<Lease> {
    let mut entries = sessions().lock().map_err(|_| BrowserError::Storage)?;
    if entries.is_empty() {
        std::thread::Builder::new()
            .name("project-chrome-leases".into())
            .spawn(|| loop {
                std::thread::sleep(Duration::from_secs(60));
                let Ok(mut entries) = sessions().lock() else {
                    break;
                };
                entries.retain(|_, (last, lease)| {
                    last.elapsed() < IDLE || Arc::strong_count(lease) > 1
                });
                if entries.is_empty() {
                    break;
                }
            })
            .map_err(|_| BrowserError::Storage)?;
    }
    if entries.len() >= MAX_SESSIONS && !entries.contains_key(key) {
        return Err(BrowserError::Transport);
    }
    let (last, lease) = entries
        .entry(key.clone())
        .or_insert_with(|| (Instant::now(), Lease::default()));
    *last = Instant::now();
    Ok(lease.clone())
}

pub(crate) fn project_call(
    home: &Path,
    session: Uuid,
    params: Value,
) -> std::result::Result<Value, String> {
    run(home, session, params).map_err(|error| error.to_string())
}

fn run(home: &Path, session: Uuid, params: Value) -> super::Result<Value> {
    let key = (config::client_id(home), session);
    let root = bridge_root()?;
    if !install::configured(home, true)? || !config::load(&root, &key.0)?.enabled {
        return Err(BrowserError::Disabled);
    }
    call(&root, &key, params)
}

fn call(root: &Path, key: &Key, params: Value) -> super::Result<Value> {
    let lease = acquire(key)?;
    let mut client = lease.lock().map_err(|_| BrowserError::Storage)?;
    let reply = mcp::execute(root, &key.0, &params, &mut client)?;
    Ok(mcp::tool_result(reply))
}

#[cfg(test)]
mod tests;
