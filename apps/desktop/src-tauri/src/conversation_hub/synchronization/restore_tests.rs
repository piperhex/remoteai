use super::super::bin_test_support::{Fixture, CATALOGS, CATALOG_TABLES, HISTORY, OTHER, THREAD};
use super::super::home_migration_provider::MigrationModelProvider;
use super::tests::{planned_transfer, source};
use super::*;

const LOCAL: &str = "thread_id = 'thread-a' AND host_id = 'local-host'";
const REMOTE: &str = "thread_id = 'thread-a' AND host_id = 'remote-host'";
const TIMELINE: &str = "thread_timeline_ledger";

fn commit(from: &Fixture, to: &Fixture, moving: bool) -> Result<Value, SyncError> {
    let mut entry = planned_transfer(from, moving);
    let preview = planning::preview_at_target(&to.home, &mut entry)?;
    let overwrites = serde_json::from_value(preview["duplicateIds"].clone()).unwrap();
    planning::commit_at_target(
        &to.home,
        &mut entry,
        overwrites,
        MigrationModelProvider::Gui,
    )
    .map_err(SyncError::from)
}

fn assert_incompatible(from: &Fixture, to: &Fixture, moving: bool) {
    let original = from.dump(THREAD);
    let bytes = fs::read(from.snapshot().path).unwrap();
    let error = commit(from, to, moving).unwrap_err();
    assert_eq!(boundary_error(&error), INCOMPATIBLE);
    assert_eq!(from.dump(THREAD), original);
    assert_eq!(fs::read(from.snapshot().path).unwrap(), bytes);
}

#[test]
fn sync_maps_catalogs_and_timeline_to_the_target_local_host_only() {
    let from = source();
    let to = source();
    to.discard();
    let other = to.dump(OTHER);
    let mut remote = Vec::new();
    for catalog in CATALOGS {
        to.sql(
            catalog,
            "UPDATE local_thread_catalog_hosts SET host_id = 'target' WHERE host_kind = 'local'",
        );
        for table in CATALOG_TABLES {
            remote.push(to.rows(catalog, table, REMOTE));
        }
    }
    let result = commit(&from, &to, true).unwrap();
    assert_eq!(result["completedCount"], 1);
    from.assert_removed();
    assert_eq!(to.dump(OTHER), other);
    let mut remote = remote.into_iter();
    for catalog in CATALOGS {
        for table in CATALOG_TABLES {
            let rows = to.rows(
                catalog,
                table,
                "thread_id = 'thread-a' AND host_id = 'target'",
            );
            assert_eq!(rows.len(), 1);
            let provider = if table == TIMELINE {
                "custom-provider"
            } else {
                "codex-switch-gui"
            };
            assert_eq!(rows[0][2], SqlValue::Text(provider.into()));
            assert_eq!(rows[0][3], SqlValue::Text("本地会话".into()));
            assert!(to.rows(catalog, table, LOCAL).is_empty());
            assert_eq!(to.rows(catalog, table, REMOTE), remote.next().unwrap());
        }
    }
}

#[test]
fn missing_timeline_database_rolls_back_even_when_projections_are_optional() {
    let from = source();
    let to = source();
    to.discard();
    fs::remove_file(to.home.join(CATALOGS[1])).unwrap();
    assert_incompatible(&from, &to, true);
    assert!(!to.home.join(CATALOGS[1]).exists());
    assert!(to.rows(CATALOGS[0], TIMELINE, LOCAL).is_empty());
    assert!(to
        .rows(HISTORY, "thread_items", "thread_id = 'thread-a'")
        .is_empty());
    assert!(gather_snapshots(&to.home)
        .unwrap()
        .iter()
        .all(|item| item.session_id != THREAD));
}

#[test]
fn existing_catalog_without_a_projection_table_is_not_optional() {
    let from = source();
    let to = source();
    to.discard();
    to.sql(CATALOGS[0], "DROP TABLE local_thread_catalog_scan_entries");
    assert_incompatible(&from, &to, false);
    assert!(to
        .rows(CATALOGS[0], "local_thread_catalog", LOCAL)
        .is_empty());
}

#[test]
fn renamed_history_payload_rolls_back_an_overwrite_instead_of_losing_blobs() {
    let from = source();
    let to = source();
    to.sql(
        HISTORY,
        "ALTER TABLE thread_items RENAME COLUMN payload TO payload_v2;
        UPDATE thread_items SET payload_v2 = X'4321' WHERE thread_id = 'thread-a'",
    );
    let original = to.dump(THREAD);
    let bytes = fs::read(to.snapshot().path).unwrap();
    assert_incompatible(&from, &to, true);
    assert_eq!(to.dump(THREAD), original);
    assert_eq!(fs::read(to.snapshot().path).unwrap(), bytes);
}

#[test]
fn missing_value_for_a_required_target_column_is_permanent() {
    let from = source();
    let to = source();
    to.discard();
    to.sql(
        HISTORY,
        "DROP TABLE thread_items;
        CREATE TABLE thread_items (thread_id TEXT, ordinal INTEGER, payload BLOB, score REAL,
        note TEXT, required_v2 TEXT NOT NULL, PRIMARY KEY (thread_id, ordinal))",
    );
    assert_incompatible(&from, &to, true);
    assert!(to.rows(HISTORY, "thread_items", "1=1").is_empty());
}

#[test]
fn a_narrower_history_key_must_not_silently_replace_rows() {
    let from = source();
    let to = source();
    to.discard();
    to.sql(
        HISTORY,
        "CREATE UNIQUE INDEX one_item ON thread_items(thread_id)",
    );
    assert_incompatible(&from, &to, false);
    assert!(to
        .rows(HISTORY, "thread_items", "thread_id = 'thread-a'")
        .is_empty());
}

#[test]
fn remote_copy_keeps_the_timeline_and_supports_new_columns_with_defaults() {
    let from = source();
    let to = source();
    to.discard();
    let original = from.dump(THREAD);
    to.sql(
        HISTORY,
        "ALTER TABLE thread_items ADD COLUMN version INTEGER NOT NULL DEFAULT 2",
    );
    commit(&from, &to, false).unwrap();
    assert_eq!(from.dump(THREAD), original);
    for catalog in CATALOGS {
        assert_eq!(
            to.rows(catalog, TIMELINE, LOCAL),
            from.rows(catalog, TIMELINE, LOCAL)
        );
    }
    let mut expected = from.rows(HISTORY, "thread_items", "thread_id = 'thread-a'");
    for row in &mut expected {
        row.push(SqlValue::Integer(2));
    }
    assert_eq!(
        to.rows(HISTORY, "thread_items", "thread_id = 'thread-a'"),
        expected
    );
}

#[test]
fn a_busy_database_still_allows_retries() {
    let error = SyncError::from("database is locked".to_string());
    assert!(matches!(error, SyncError::Storage(_)));
}
