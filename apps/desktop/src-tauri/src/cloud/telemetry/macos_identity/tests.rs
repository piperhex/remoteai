use super::*;
use serde_json::json;
use std::{fs, sync::Barrier, thread};
use tempfile::tempdir;

fn legacy_file(path: &Path, id: Uuid) {
    let value = json!({
        "deviceId": id,
        "platform": std::env::consts::OS,
        "reportedAt": "2026-01-01T00:00:00Z",
        "reportedVersion": "2.5.3",
    });
    fs::write(path, value.to_string()).unwrap();
}

#[test]
fn upgrade_keeps_reporting_metadata_and_reinstall_recovers_the_same_id() {
    let user = tempdir().unwrap();
    let registry = Registry::in_directory(user.path());
    let home = tempdir().unwrap();
    let path = home.path().join("installation.json");
    let id = Uuid::new_v4();
    legacy_file(&path, id);

    let original = fs::read(&path).unwrap();
    let migrated = load_from(&path, Some(&registry)).unwrap();
    assert_eq!(migrated.device_id, id.to_string());
    assert_eq!(migrated.reported_version.as_deref(), Some("2.5.3"));
    assert_eq!(
        migrated.reported_at.as_deref(),
        Some("2026-01-01T00:00:00Z")
    );
    assert_eq!(fs::read(&path).unwrap(), original);
    home.close().unwrap();

    let restarted = Registry::in_directory(user.path());
    let new_home = tempdir().unwrap();
    let path = new_home.path().join("installation.json");
    let restored = load_from(&path, Some(&restarted)).unwrap();
    assert_eq!(restored.device_id, migrated.device_id);
    assert!(restored.reported_at.is_none());
    assert!(restored.reported_version.is_none());
    assert_eq!(
        read_installation_file(&path).unwrap().unwrap().device_id,
        migrated.device_id
    );
}

#[test]
fn local_identity_survives_damaged_state_and_a_foreign_backup() {
    let user = tempdir().unwrap();
    let registry = Registry::in_directory(user.path());
    let path = user.path().join("home/installation.json");
    let first = load_from(&path, Some(&registry)).unwrap();
    assert_eq!(
        Uuid::parse_str(&first.device_id).unwrap().get_version_num(),
        4
    );
    fs::write(&path, b"broken").unwrap();
    assert_eq!(
        load_from(&path, Some(&registry)).unwrap().device_id,
        first.device_id
    );
    legacy_file(&path, Uuid::new_v4());
    let recovered = load_from(&path, Some(&registry)).unwrap();
    assert_eq!(recovered.device_id, first.device_id);
    assert!(recovered.reported_at.is_none());
    assert!(recovered.reported_version.is_none());
}

#[test]
fn an_unreadable_legacy_file_never_initializes_another_identity() {
    let user = tempdir().unwrap();
    let registry = Registry::in_directory(user.path());
    let path = user.path().join("installation.json");
    fs::create_dir(&path).unwrap();
    assert!(load_from(&path, Some(&registry)).is_err());
    fs::remove_dir(&path).unwrap();
    let original = Uuid::new_v4();
    legacy_file(&path, original);
    assert_eq!(
        load_from(&path, Some(&registry)).unwrap().device_id,
        original.to_string()
    );
}

#[test]
fn concurrent_startup_workers_and_distinct_homes_adopt_one_id() {
    const WORKERS: usize = 8;
    let user = tempdir().unwrap();
    let start = Barrier::new(WORKERS);
    thread::scope(|scope| {
        let workers: Vec<_> = (0..WORKERS)
            .map(|index| {
                let path = user
                    .path()
                    .join(format!("home-{}/installation.json", index % 2));
                let registry = Registry::in_directory(user.path());
                let start = &start;
                scope.spawn(move || {
                    start.wait();
                    load_from(&path, Some(&registry)).unwrap().device_id
                })
            })
            .collect();
        let ids: Vec<_> = workers
            .into_iter()
            .map(|worker| worker.join().unwrap())
            .collect();
        assert!(ids.iter().all(|id| id == &ids[0]));
    });
}

#[test]
fn test_identifiers_stay_isolated_from_the_desktop_record() {
    let user = tempdir().unwrap();
    let path = user.path().join("installation.json");
    assert!(load(&path, IDENTIFIER).is_err());
    assert_eq!(fs::read_dir(user.path()).unwrap().count(), 0);
    let id = load(&path, "test.one").unwrap().device_id;
    assert_eq!(load(&path, "test.one").unwrap().device_id, id);
    let other = user.path().join("other/installation.json");
    assert_ne!(load(&other, "test.two").unwrap().device_id, id);
}
