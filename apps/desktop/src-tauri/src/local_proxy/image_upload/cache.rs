//! Request workers serialize uploads of the same bytes for the same destination.
//! The registry lock never covers I/O or an individual image's upload.
use super::store;
use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};

pub(super) type Key = [u8; 32];
const MAX_KEYS: usize = 1024;
const FAILED_UPLOAD_SECONDS: i64 = 30;
const UNSUPPORTED_SECONDS: i64 = 300;
const MAX_LIFETIME_SECONDS: i64 = 30 * 24 * 60 * 60;

#[derive(Clone)]
pub(super) struct Reference {
    pub id: String,
    pub expires: i64,
}

impl Reference {
    pub(super) fn new(id: String, expiration: Option<i64>) -> Option<Self> {
        let now = now();
        let maximum = now + MAX_LIFETIME_SECONDS;
        let expires = expiration.unwrap_or(maximum).min(maximum);
        (expires > now).then_some(Self { id, expires })
    }
}

pub(super) struct Used {
    pub key: Key,
    pub id: String,
    pub fresh: bool,
}

type Slot = Arc<Mutex<Option<Reference>>>;

/// A temporary upload outage need not invalidate files already available to the model.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Pause {
    Uploads,
    References,
}

#[derive(Default)]
pub(super) struct Cache {
    entries: Mutex<HashMap<Key, Slot>>,
    paused: Mutex<HashMap<Key, (Pause, i64)>>,
}

fn now() -> i64 {
    chrono::Utc::now().timestamp()
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|error| error.into_inner())
}

pub(super) fn shared() -> &'static Cache {
    static CACHE: OnceLock<Cache> = OnceLock::new();
    CACHE.get_or_init(Cache::default)
}

impl Cache {
    fn slot(&self, key: Key) -> Slot {
        let mut entries = lock(&self.entries);
        if entries.len() >= MAX_KEYS {
            // Active workers retain their slots. The disk cache can repopulate idle entries.
            entries.retain(|_, slot| Arc::strong_count(slot) > 1);
        }
        entries.entry(key).or_default().clone()
    }

    pub(super) fn pause(&self, scope: Key, reason: Pause) {
        let mut paused = lock(&self.paused);
        let now = now();
        let seconds = match reason {
            Pause::Uploads => FAILED_UPLOAD_SECONDS,
            Pause::References => UNSUPPORTED_SECONDS,
        };
        if paused.len() >= MAX_KEYS {
            paused.retain(|_, (_, until)| *until > now);
            if paused.len() >= MAX_KEYS && !paused.contains_key(&scope) {
                return;
            }
        }
        // An in-flight upload failure cannot override a stronger reference rejection.
        if reason == Pause::Uploads
            && matches!(paused.get(&scope), Some((Pause::References, until)) if *until > now)
        {
            return;
        }
        paused.insert(scope, (reason, now + seconds));
    }

    fn active_pause(&self, scope: &Key, now: i64) -> Option<Pause> {
        let (reason, until) = *lock(&self.paused).get(scope)?;
        (until > now).then_some(reason)
    }

    pub(super) fn get(
        &self,
        scope: Key,
        key: Key,
        upload: impl FnOnce() -> Option<Reference>,
    ) -> Option<Used> {
        let entry = self.slot(key);
        let mut slot = lock(&entry);
        let now = now();
        let pause = self.active_pause(&scope, now);
        if pause == Some(Pause::References) {
            return None;
        }
        if slot.as_ref().is_none_or(|value| value.expires <= now) {
            *slot = store::load(&key, now);
        }
        if let Some(value) = slot.as_ref() {
            return Some(Used {
                key,
                id: value.id.clone(),
                fresh: false,
            });
        }
        if pause == Some(Pause::Uploads) {
            return None;
        }
        let Some(value) = upload() else {
            self.pause(scope, Pause::Uploads);
            return None;
        };
        store::save(&key, &value, now);
        let id = value.id.clone();
        *slot = Some(value);
        Some(Used {
            key,
            id,
            fresh: true,
        })
    }

    pub(super) fn forget(&self, used: &Used) {
        let entry = self.slot(used.key);
        let mut slot = lock(&entry);
        // A concurrent request may already have refreshed an expired reference.
        if slot.as_ref().is_some_and(|value| value.id == used.id) {
            *slot = None;
        }
        store::forget(&used.key, &used.id);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn expiration_refreshes_before_the_next_send_and_rejections_block_cached_files() {
        let cache = Cache::default();
        let scope = [1; 32];
        let key = [2; 32];
        let _directory = store::RequestScope::enter(None);
        *lock(&cache.slot(key)) = Some(Reference {
            id: "expired".into(),
            expires: now(),
        });
        let new = cache
            .get(scope, key, || Reference::new("live".into(), None))
            .unwrap();
        assert!(new.fresh);
        assert_eq!(new.id, "live");
        cache.pause(scope, Pause::References);
        cache.pause(scope, Pause::Uploads);
        assert!(cache
            .get(scope, key, || panic!("unexpected upload"))
            .is_none());
    }

    #[test]
    fn another_process_cache_reuses_only_live_references_and_forgets_stale_ids() {
        let temp = tempfile::tempdir().unwrap();
        let _scope = store::RequestScope::enter(Some(temp.path().to_owned()));
        let upload = || Reference::new("file-1".into(), None);
        let first = Cache::default().get([1; 32], [2; 32], upload).unwrap();
        assert!(first.fresh);
        let restarted = Cache::default();
        let hit = restarted
            .get([1; 32], [2; 32], || panic!("unexpected upload"))
            .unwrap();
        assert!(!hit.fresh);
        assert_eq!(hit.id, first.id);
        restarted.forget(&hit);
        let new = restarted
            .get([1; 32], [2; 32], || Reference::new("file-2".into(), None))
            .unwrap();
        restarted.forget(&hit);
        assert_eq!(store::load(&new.key, now()).unwrap().id, "file-2");
        assert!(store::load(&new.key, now() + MAX_LIFETIME_SECONDS).is_none());
    }
}
