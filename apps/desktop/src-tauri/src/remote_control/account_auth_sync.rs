//! One compatibility read per batch of credential notifications from an older server.
use std::{
    collections::{hash_map::Entry, HashMap, HashSet},
    sync::{Mutex, OnceLock},
};
use tauri::Runtime;

pub(super) fn receive<R: Runtime>(
    app: &tauri::AppHandle<R>,
    config: &crate::cloud::RemoteControlConfig,
    account_ids: Vec<String>,
) {
    // Older servers only signal a rotation. New servers send the account itself.
    if crate::cloud::account_updates_active(app) {
        return;
    }
    let app = app.clone();
    let access_token = config.access_token.clone();
    let Some(mut guard) = PendingPull::acquire(&access_token, account_ids) else {
        return;
    };
    tauri::async_runtime::spawn(async move {
        while let Some(ids) = guard.take_pending() {
            if crate::cloud::account_updates_active(&app) {
                break;
            }
            if let Err(error) =
                crate::cloud::pull_refreshed_accounts(&app, &access_token, ids).await
            {
                eprintln!("Account credential download failed: {error}");
            }
        }
    });
}

fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 160
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
}

// The legacy endpoint returns every account. Share one reader per login, and keep only
// rotations received while a request was in flight for the next read.
struct PendingPull(Option<String>);
static PENDING: OnceLock<Mutex<HashMap<String, HashSet<String>>>> = OnceLock::new();

impl PendingPull {
    fn acquire(key: &str, ids: Vec<String>) -> Option<Self> {
        let ids: HashSet<_> = ids.into_iter().filter(|id| valid_id(id)).collect();
        if ids.is_empty() {
            return None;
        }
        let mut pending = PENDING.get_or_init(Mutex::default).lock().ok()?;
        match pending.entry(key.to_owned()) {
            Entry::Occupied(mut entry) => {
                entry.get_mut().extend(ids);
                None
            }
            Entry::Vacant(entry) => {
                entry.insert(ids);
                Some(Self(Some(key.to_owned())))
            }
        }
    }

    fn take_pending(&mut self) -> Option<HashSet<String>> {
        let key = self.0.as_ref()?;
        let mut pending = PENDING.get_or_init(Mutex::default).lock().ok()?;
        let ids = pending.get_mut(key)?;
        if !ids.is_empty() {
            return Some(std::mem::take(ids));
        }
        pending.remove(key);
        self.0 = None;
        None
    }
}

impl Drop for PendingPull {
    fn drop(&mut self) {
        let Some(id) = &self.0 else { return };
        match PENDING.get_or_init(Mutex::default).lock() {
            Ok(mut pending) => {
                pending.remove(id);
            }
            Err(error) => eprintln!("Could not release credential download: {error}"),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn coalesces_updates_without_losing_a_new_rotation_or_releasing_the_next_worker() {
        let key = uuid::Uuid::new_v4().to_string();
        let acquire = |ids: &[&str]| {
            PendingPull::acquire(&key, ids.iter().map(|id| id.to_string()).collect())
        };
        assert!(acquire(&["", "../invalid"]).is_none());
        let mut first = acquire(&["a", "a", "b", "!"]).unwrap();
        assert!(acquire(&["b", "c"]).is_none());
        assert_eq!(
            first.take_pending(),
            Some(HashSet::from(["a".into(), "b".into(), "c".into()]))
        );
        assert!(acquire(&["c"]).is_none());
        assert_eq!(first.take_pending(), Some(HashSet::from(["c".into()])));
        assert_eq!(first.take_pending(), None);
        let second = acquire(&["a"]).unwrap();
        drop(first);
        assert!(acquire(&["b"]).is_none());
        drop(second);
        assert!(acquire(&["a"]).is_some());
    }
}
