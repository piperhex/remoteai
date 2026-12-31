//! Older hosts announce credential rotations without sending the accounts themselves.
//! A failed batch sleeps until another notification or a freshly authenticated connection.
use super::{
    account_updates_active, credential_session::SessionEpoch, refreshed_accounts, CloudCredentials,
    HookSession,
};
use std::{
    collections::{HashMap, HashSet},
    sync::MutexGuard,
};
use tauri::{async_runtime, AppHandle, Runtime};

// Include the first read. Repeated reconnects (e.g. after an HTTP 401) cannot poll forever.
const MAX_READS_PER_NOTIFICATION: u8 = 3;

pub(crate) enum Signal {
    Authenticated,
    Rotated(Vec<String>),
}

#[derive(Debug, Default, PartialEq)]
enum Reader {
    #[default]
    Idle,
    Scheduled,
    Reading,
    Reconnected,
}

struct Batch {
    through: u64,
    ids: HashSet<String>,
}

/// Owned by one login epoch. Never key pending credentials by a reusable or rotating token.
#[derive(Debug, Default)]
pub(super) struct Pending {
    // Keep IDs until a read or push that started after their latest rotation succeeds.
    ids: HashMap<String, u64>,
    sequence: u64,
    reader: Reader,
    remaining: u8,
}

fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 160
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
}

impl Pending {
    fn schedule(&mut self, signal: Signal) -> bool {
        match signal {
            Signal::Rotated(ids) => {
                let mut valid = ids.into_iter().filter(|id| valid_id(id)).peekable();
                if valid.peek().is_none() {
                    return false;
                }
                self.sequence += 1;
                self.ids.extend(valid.map(|id| (id, self.sequence)));
                self.remaining = MAX_READS_PER_NOTIFICATION;
            }
            Signal::Authenticated if self.reader == Reader::Reading => {
                // A reconnect can win the race with a slow failing GET.
                self.reader = Reader::Reconnected;
            }
            Signal::Authenticated => {}
        }
        if self.reader != Reader::Idle || self.ids.is_empty() || self.remaining == 0 {
            return false;
        }
        self.reader = Reader::Scheduled;
        true
    }

    fn begin(&mut self, live: bool) -> Option<Batch> {
        if live || self.ids.is_empty() || self.remaining == 0 {
            self.reader = Reader::Idle;
            return None;
        }
        self.reader = Reader::Reading;
        self.remaining -= 1;
        Some(Batch {
            through: self.sequence,
            ids: self.ids.keys().cloned().collect(),
        })
    }

    fn finish(&mut self, batch: Batch, success: bool, live: bool) -> Option<Batch> {
        // A second rotation of the same account during the GET still needs its own read.
        let wake = self.sequence != batch.through || self.reader == Reader::Reconnected;
        if success {
            self.acknowledge(batch.through);
        }
        self.reader = Reader::Idle;
        if wake {
            return self.begin(live);
        }
        None
    }

    fn acknowledge(&mut self, through: u64) {
        self.ids.retain(|_, sequence| *sequence > through);
        if self.ids.is_empty() {
            self.remaining = 0;
        }
    }
}

fn pending(login: &SessionEpoch) -> Option<MutexGuard<'_, Pending>> {
    login
        .rotations
        .lock()
        .map_err(|_| {
            eprintln!("Credential notification queue unavailable");
        })
        .ok()
}

/// An accounts frame can take time to apply. A later notification belongs to the next frame.
pub(super) struct Snapshot<'a> {
    login: &'a SessionEpoch,
    through: u64,
}

impl<'a> Snapshot<'a> {
    pub(super) fn capture(credentials: &'a CloudCredentials) -> Option<Self> {
        let login = &credentials.session.as_ref()?.epoch;
        let through = pending(login)?.sequence;
        Some(Self { login, through })
    }

    pub(super) fn applied(self) {
        if let Some(mut queue) = pending(self.login) {
            queue.acknowledge(self.through);
        }
    }
}

pub(crate) fn receive<R: Runtime>(app: &AppHandle<R>, session: &HookSession, signal: Signal) {
    // Detach only the reader, never block the control socket on a cloud request.
    drop(schedule(app, session, signal));
}

pub(super) fn schedule<R: Runtime>(
    app: &AppHandle<R>,
    session: &HookSession,
    signal: Signal,
) -> Option<async_runtime::JoinHandle<()>> {
    let login = session.current_epoch(app)?;
    {
        let mut queue = pending(&login)?;
        if account_updates_active(app) || !queue.schedule(signal) {
            return None;
        }
    }
    let app = app.clone();
    let session = session.clone();
    Some(async_runtime::spawn_blocking(move || {
        let mut next =
            pending(&login).and_then(|mut queue| queue.begin(account_updates_active(&app)));
        while let Some(batch) = next {
            let result = refreshed_accounts::pull_refreshed_accounts(&app, &session, &batch.ids);
            if result.is_err() {
                // Cloud errors may contain response bodies or account identifiers.
                eprintln!("Account credential download failed");
            }
            next = pending(&login).and_then(|mut queue| {
                queue.finish(
                    batch,
                    matches!(result, Ok(true)),
                    account_updates_active(&app),
                )
            });
        }
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cloud::credential_tests::{respond, Fixture};
    use serde_json::json;

    fn rotated(ids: &[&str]) -> Signal {
        Signal::Rotated(ids.iter().copied().map(String::from).collect())
    }

    #[test]
    fn one_reader_coalesces_and_requeues_only_failed_or_new_rotations() {
        let mut queue = Pending::default();
        assert!(!queue.schedule(rotated(&["", "../invalid"])));
        assert!(queue.schedule(rotated(&["a", "a", "b", "!"])));
        assert!(!queue.schedule(rotated(&["b", "c"])));
        let batch = queue.begin(false).unwrap();
        assert_eq!(
            batch.ids,
            HashSet::from(["a".into(), "b".into(), "c".into()])
        );
        assert!(!queue.schedule(rotated(&["c"])));
        let second = queue.finish(batch, true, false).unwrap();
        assert_eq!(second.ids, HashSet::from(["c".into()]));
        assert!(queue.finish(second, false, false).is_none());
        assert!(!queue.schedule(rotated(&["!"])));
        assert!(queue.schedule(rotated(&["d"])));
        let retry = queue.begin(false).unwrap();
        assert_eq!(retry.ids, HashSet::from(["c".into(), "d".into()]));
        assert!(!queue.schedule(rotated(&["d", "e"])));
        let merged = queue.finish(retry, false, false).unwrap();
        assert_eq!(
            merged.ids,
            HashSet::from(["c".into(), "d".into(), "e".into()])
        );
        assert!(queue.finish(merged, true, false).is_none());
        assert!(!queue.schedule(Signal::Authenticated));
    }

    #[test]
    fn a_valid_snapshot_covers_the_old_reader_but_not_later_rotations() {
        let mut queue = Pending::default();
        assert!(queue.schedule(rotated(&["first"])));
        let batch = queue.begin(false).unwrap();
        assert!(!queue.schedule(rotated(&["second"])));
        queue.acknowledge(queue.sequence);
        assert!(!queue.schedule(rotated(&["later"])));
        let next = queue.finish(batch, false, false).unwrap();
        assert_eq!(next.ids, HashSet::from(["later".into()]));
        assert!(queue.finish(next, true, false).is_none());
        assert!(!queue.schedule(Signal::Authenticated));
    }

    #[test]
    fn live_snapshots_pause_reads_without_spending_the_retry_budget() {
        let mut queue = Pending::default();
        assert!(queue.schedule(rotated(&["a"])));
        assert!(queue.begin(true).is_none());
        assert_eq!(queue.remaining, MAX_READS_PER_NOTIFICATION);
        assert!(queue.schedule(Signal::Authenticated));
        let batch = queue.begin(false).unwrap();
        assert!(!queue.schedule(rotated(&["b"])));
        queue.acknowledge(batch.through);
        assert!(queue.finish(batch, false, true).is_none());
        assert_eq!(queue.remaining, MAX_READS_PER_NOTIFICATION);
        assert!(queue.schedule(Signal::Authenticated));
        let retry = queue.begin(false).unwrap();
        assert_eq!(retry.ids, HashSet::from(["b".into()]));
        queue.acknowledge(queue.sequence);
        assert!(queue.finish(retry, false, false).is_none());
        assert!(!queue.schedule(Signal::Authenticated));
    }

    #[test]
    fn applying_an_older_accounts_frame_preserves_a_second_rotation_of_the_same_id() {
        let fixture = Fixture::new();
        let app = fixture.app.handle();
        let credentials = fixture.credentials();
        let login = HookSession::capture(&credentials).unwrap();
        let failed_read = |ids: &[&str]| {
            let task = schedule(app, &login, rotated(ids)).unwrap();
            respond(fixture.recv("/sync/accounts"), 503, json!({}));
            async_runtime::block_on(task).unwrap();
        };
        failed_read(&["a", "b"]);
        let frame = Snapshot::capture(&credentials).unwrap();
        failed_read(&["a", "c"]);
        frame.applied();
        let epoch = &credentials.session.as_ref().unwrap().epoch;
        let ids: HashSet<_> = pending(epoch).unwrap().ids.keys().cloned().collect();
        assert_eq!(ids, HashSet::from(["a".into(), "c".into()]));
        let retry = schedule(app, &login, Signal::Authenticated).unwrap();
        respond(fixture.recv("/sync/accounts"), 200, json!({"accounts":[]}));
        async_runtime::block_on(retry).unwrap();
        assert!(schedule(app, &login, Signal::Authenticated).is_none());
        assert!(fixture.server.try_recv().unwrap().is_none());
    }

    #[test]
    fn reconnect_during_a_failing_read_wakes_once_and_repeated_denials_are_bounded() {
        let fixture = Fixture::new();
        let app = fixture.app.handle();
        let login = HookSession::capture(&fixture.credentials()).unwrap();
        let task = schedule(app, &login, rotated(&["one"])).unwrap();
        let first = fixture.recv("/sync/accounts");
        for _ in 0..3 {
            assert!(schedule(app, &login, Signal::Authenticated).is_none());
        }
        assert!(fixture.server.try_recv().unwrap().is_none());
        respond(first, 503, json!({}));
        respond(fixture.recv("/sync/accounts"), 403, json!({}));
        async_runtime::block_on(task).unwrap();
        for _ in 2..MAX_READS_PER_NOTIFICATION {
            let retry = schedule(app, &login, Signal::Authenticated).unwrap();
            respond(fixture.recv("/sync/accounts"), 403, json!({}));
            async_runtime::block_on(retry).unwrap();
        }
        assert!(schedule(app, &login, Signal::Authenticated).is_none());
        assert!(fixture.server.try_recv().unwrap().is_none());
        let fresh = schedule(app, &login, rotated(&["two"])).unwrap();
        respond(fixture.recv("/sync/accounts"), 200, json!({"accounts":[]}));
        async_runtime::block_on(fresh).unwrap();
        assert!(schedule(app, &login, Signal::Authenticated).is_none());
    }

    #[test]
    fn failed_batches_cannot_follow_a_reused_token_to_a_new_login_or_server() {
        let fixture = Fixture::new();
        let app = fixture.app.handle();
        for transition in ["same-login-name", "other-user", "server"] {
            let old = HookSession::capture(&fixture.credentials()).unwrap();
            let task = schedule(app, &old, rotated(&["one"])).unwrap();
            respond(fixture.recv("/sync/accounts"), 503, json!({}));
            async_runtime::block_on(task).unwrap();
            match transition {
                "same-login-name" => fixture.login("first"),
                "other-user" => fixture.login("second"),
                _ => {
                    crate::cloud::set_cloud_base_url_blocking(app, "http://127.0.0.1:1".into())
                        .unwrap();
                    fixture.login("second");
                }
            }
            let current = HookSession::capture(&fixture.credentials()).unwrap();
            assert!(schedule(app, &old, Signal::Authenticated).is_none());
            assert!(schedule(app, &old, rotated(&["late"])).is_none());
            assert!(schedule(app, &current, Signal::Authenticated).is_none());
            assert!(fixture.server.try_recv().unwrap().is_none());
        }
    }
}
