use super::{
    access::{with_guard, Access},
    tool::Request,
    GitError,
};
use serde_json::json;
use std::sync::{mpsc, RwLock};
use std::time::Duration;

#[test]
fn independent_reads_overlap_but_exclude_mutations_until_both_complete() {
    let lock = RwLock::default();
    std::thread::scope(|scope| {
        let (entered, received) = mpsc::channel();
        let (release, released) = mpsc::channel();
        let first = lock.read().unwrap();
        let shared = &lock;
        let worker = scope.spawn(move || {
            with_guard(shared, Access::Read, None, |_| {
                entered.send(()).unwrap();
                released.recv_timeout(Duration::from_secs(5)).unwrap();
                Ok(())
            })
        });
        let overlap = received.recv_timeout(Duration::from_secs(5));
        assert!(lock.try_write().is_err());
        drop(first);
        // A remaining reader still protects the snapshot after the first reader finishes.
        if overlap.is_ok() {
            assert!(lock.try_write().is_err());
        }
        release.send(()).unwrap();
        worker.join().unwrap().unwrap();
        overlap.expect("independent Git reads must overlap");
    });
    assert!(lock.try_write().is_ok());
}

#[test]
fn mutation_guard_excludes_readers_and_writers_and_releases_on_error() {
    let lock = RwLock::default();
    let result: super::Result<()> = with_guard(&lock, Access::Write, None, |_| {
        assert!(lock.try_read().is_err());
        assert!(lock.try_write().is_err());
        Err(GitError::Changed)
    });
    assert!(matches!(result, Err(GitError::Changed)));
    assert!(lock.try_read().is_ok());
    assert!(lock.try_write().is_ok());
}

#[test]
fn only_repository_reads_use_shared_access() {
    for request in [
        json!({"operation": "repository"}),
        json!({"operation": "changes"}),
        json!({"operation": "diff", "path": "one.txt"}),
        json!({"operation": "history", "skip": 0}),
        json!({"operation": "commitFiles", "commit": "HEAD"}),
        json!({"operation": "conflict", "path": "one.txt"}),
    ] {
        assert_access(request, Access::Read);
    }
    for request in [
        json!({"operation": "generateMessage", "files": [], "language": "zh"}),
        json!({"operation": "settings"}),
        json!({"operation": "settings", "autoMessage": true}),
        json!({"operation": "review", "action": "snapshot"}),
        json!({"operation": "action", "action": "fetch"}),
        json!({"operation": "action", "action": "switch", "target": "main"}),
        json!({"operation": "revision", "action": "checkout", "commit": "HEAD", "files": []}),
        json!({"operation": "commit", "message": "test", "files": []}),
        json!({"operation": "fileAction", "action": "rollback", "files": []}),
        json!({"operation": "resolveConflict", "path": "one.txt", "version": "v1", "content": "resolved"}),
        json!({"operation": "continueIntegration", "version": "v1"}),
    ] {
        assert_access(request, Access::Write);
    }
    assert_access(
        json!({"operation": "review", "action": "pullRequest"}),
        Access::Unlocked,
    );
}

fn assert_access(mut value: serde_json::Value, access: Access) {
    value["cwd"] = json!("/project");
    let request: Request =
        serde_json::from_value(value.clone()).unwrap_or_else(|error| panic!("{value}: {error}"));
    assert_eq!(request.access(), access, "{value}");
}

#[test]
fn workflow_operations_require_the_declared_access_mode() {
    assert_access(
        json!({"operation":"sync","request":{"action":"clone","url":"https://example.org/repo.git"}}),
        Access::Checkout,
    );
    for (operation, payload) in [
        ("staging", json!({"action":"options"})),
        ("sync", json!({"action":"inspect"})),
        ("timeline", json!({"action":"search","skip":0,"filters":{}})),
        ("workspace", json!({"action":"trees"})),
        ("workspace", json!({"action":"saves"})),
        (
            "workspace",
            json!({"action":"treeFiles","pair":{"left":"","right":"other"}}),
        ),
    ] {
        assert_access(
            json!({"operation":operation,"request":payload}),
            Access::Read,
        );
    }
    for (operation, payload) in [
        ("staging", json!({"action":"stage","files":[]})),
        (
            "sync",
            json!({"action":"createBranch","branch":"feature","from":"abc","checkout":true}),
        ),
        (
            "timeline",
            json!({"action":"integration","mode":"abort","version":"v1"}),
        ),
        (
            "workspace",
            json!({"action":"newTree","branch":"test","base":"abc","existing":false}),
        ),
        (
            "workspace",
            json!({"action":"applyPatch","input":{"patch":"x","version":"1"}}),
        ),
        (
            "workspace",
            json!({"action":"prCheckout","pr":{"number":1,"oid":"abc"},"head":"def"}),
        ),
    ] {
        assert_access(
            json!({"operation":operation,"request":payload}),
            Access::Write,
        );
    }
    assert_access(
        json!({"operation":"workspace","request":{"action":"pullRequest","number":1}}),
        Access::Unlocked,
    );
    for operation in ["timeline", "workspace", "staging", "sync"] {
        assert!(serde_json::from_value::<Request>(json!({
            "operation":operation,"cwd":"/project","request":{"action":"exec","args":["checkout","main"]}
        })).is_err());
    }
}
