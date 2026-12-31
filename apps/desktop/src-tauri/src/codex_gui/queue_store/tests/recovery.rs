use super::*;
use serde_json::Value;

fn seed_legacy(connection: &Connection) -> Value {
    let legacy = json!({"revision":42,"threads":{"old":[],"pending":[draft()]}});
    connection
        .execute("INSERT INTO outbox VALUES (1, ?1)", [legacy.to_string()])
        .unwrap();
    legacy
}

#[test]
fn locked_legacy_queue_stays_readable_and_publishes_once_after_unlock() {
    let root = tempfile::tempdir().unwrap();
    let mut writer = connect(root.path()).unwrap();
    let legacy = seed_legacy(&writer);
    let lock = writer
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .unwrap();
    let mut revisions = Vec::new();
    let mut load = || {
        let reader = connect(root.path()).unwrap();
        let snapshot = access_store(reader, None, |revision| revisions.push(revision)).unwrap();
        serde_json::to_value(snapshot).unwrap()
    };
    let start = std::time::Instant::now();
    assert_eq!(load(), legacy);
    assert!(start.elapsed() < BUSY_TIMEOUT);
    lock.rollback().unwrap();

    let compacted = json!({"revision":43,"threads":{"pending":[draft()]}});
    assert_eq!(load(), compacted);
    assert_eq!(load(), compacted);
    assert_eq!(revisions, [43]);
}

#[test]
fn failed_cleanup_preserves_the_snapshot_but_explicit_writes_still_fail() {
    let root = tempfile::tempdir().unwrap();
    let connection = connect(root.path()).unwrap();
    let legacy = seed_legacy(&connection);
    connection
        .execute_batch(
            "CREATE TRIGGER reject_update BEFORE UPDATE ON outbox
             BEGIN SELECT RAISE(ABORT, 'write unavailable'); END;",
        )
        .unwrap();
    let unexpected = |_| panic!("failed writes must not publish");
    let restored = access_store(connection, None, unexpected).unwrap();
    assert_eq!(serde_json::to_value(&restored).unwrap(), legacy);
    let result = access_store(connect(root.path()).unwrap(), Some(restored), unexpected);
    assert!(matches!(result, Err(QueueError::Storage)));
    let retained = read(&connect(root.path()).unwrap()).unwrap();
    assert_eq!(serde_json::to_value(retained).unwrap(), legacy);
}

#[test]
fn unreadable_snapshots_still_fail_without_publishing_or_replacing_the_queue() {
    let root = tempfile::tempdir().unwrap();
    let connection = connect(root.path()).unwrap();
    connection
        .execute("INSERT INTO outbox VALUES (1, 'invalid json')", [])
        .unwrap();
    let result = access_store(connection, None, |_| {
        panic!("read failure must not publish")
    });
    assert!(matches!(result, Err(QueueError::Storage)));
    assert!(read(&connect(root.path()).unwrap()).is_err());
}
