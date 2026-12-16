use super::*;
use serde_json::json;
use std::{fs, os::windows::fs::OpenOptionsExt, sync::Barrier, thread};
use tempfile::tempdir;

struct RegistryFixture(String);

impl RegistryFixture {
    fn new() -> Self {
        Self(format!("RemoteAI-telemetry-test-{}", Uuid::new_v4()))
    }

    fn open(&self) -> RegKey {
        RegKey::predef(HKEY_CURRENT_USER_LOCAL_SETTINGS)
            .open_subkey(&self.0)
            .unwrap()
    }

    fn load(&self, path: &Path) -> Result<InstallationState, String> {
        load_from(path, Some(&self.0))
    }
}

impl Drop for RegistryFixture {
    fn drop(&mut self) {
        let root = RegKey::predef(HKEY_CURRENT_USER_LOCAL_SETTINGS);
        if let Err(error) = root.delete_subkey(&self.0) {
            assert_eq!(error.kind(), io::ErrorKind::NotFound);
        }
    }
}

fn write_legacy_file(path: &Path, id: &str) {
    let state = json!({
        "deviceId": id,
        "platform": "windows",
        "reportedAt": "2026-01-01T00:00:00Z",
        "reportedVersion": "1.0.0",
    });
    fs::write(path, state.to_string()).unwrap();
}

#[test]
fn migrates_existing_id_and_recovers_it_after_all_application_files_are_removed() {
    let registry = RegistryFixture::new();
    let app_data = tempdir().unwrap();
    let path = app_data.path().join("installation.json");
    let id = Uuid::new_v4().to_string();
    write_legacy_file(&path, &id);

    let migrated = registry.load(&path).unwrap();
    assert_eq!(migrated.device_id, id);
    assert_eq!(migrated.reported_version.as_deref(), Some("1.0.0"));
    assert_eq!(
        migrated.reported_at.as_deref(),
        Some("2026-01-01T00:00:00Z")
    );
    assert_eq!(
        registry.open().get_value::<String, _>(DEVICE_ID).unwrap(),
        id
    );
    app_data.close().unwrap();

    let reinstalled = tempdir().unwrap();
    let path = reinstalled.path().join("installation.json");
    let recovered = registry.load(&path).unwrap();
    assert_eq!(recovered.device_id, id);
    assert!(recovered.reported_at.is_none());
    assert!(recovered.reported_version.is_none());
    assert_eq!(
        read_installation_file(&path).unwrap().unwrap().device_id,
        id
    );
}

#[test]
fn registry_id_recovers_damaged_files_and_wins_over_a_foreign_backup() {
    let registry = RegistryFixture::new();
    let app_data = tempdir().unwrap();
    let path = app_data.path().join("installation.json");
    let first = registry.load(&path).unwrap();
    assert_eq!(
        Uuid::parse_str(&first.device_id).unwrap().get_version_num(),
        4
    );

    fs::write(&path, b"broken").unwrap();
    assert_eq!(registry.load(&path).unwrap().device_id, first.device_id);
    write_legacy_file(&path, &Uuid::new_v4().to_string());
    let recovered = registry.load(&path).unwrap();
    assert_eq!(recovered.device_id, first.device_id);
    assert!(recovered.reported_version.is_none());
}

#[test]
fn inaccessible_legacy_file_cannot_register_a_new_id() {
    let registry = RegistryFixture::new();
    let app_data = tempdir().unwrap();
    let path = app_data.path().join("installation.json");
    let id = Uuid::new_v4().to_string();
    write_legacy_file(&path, &id);
    let exclusive = fs::File::options()
        .read(true)
        .share_mode(0)
        .open(&path)
        .unwrap();
    assert!(registry.load(&path).is_err());
    drop(exclusive);
    assert_eq!(registry.load(&path).unwrap().device_id, id);
}

#[test]
fn a_registry_read_error_leaves_both_stores_untouched_until_retry() {
    let registry = RegistryFixture::new();
    let app_data = tempdir().unwrap();
    let path = app_data.path().join("installation.json");
    let (key, _) = RegKey::predef(HKEY_CURRENT_USER_LOCAL_SETTINGS)
        .create_subkey(&registry.0)
        .unwrap();
    key.set_value(DEVICE_ID, &42u32).unwrap();
    assert!(registry.load(&path).is_err());
    assert_eq!(key.get_value::<u32, _>(DEVICE_ID).unwrap(), 42);
    assert!(!path.exists());

    let original = Uuid::new_v4().to_string();
    key.set_value(DEVICE_ID, &original).unwrap();
    assert_eq!(registry.load(&path).unwrap().device_id, original);
}

#[test]
fn simultaneous_first_launches_share_the_persisted_id() {
    const WORKERS: usize = 8;
    let registry = RegistryFixture::new();
    let app_data = tempdir().unwrap();
    let path = app_data.path().join("installation.json");
    let start = Barrier::new(WORKERS);
    thread::scope(|scope| {
        let workers: Vec<_> = (0..WORKERS)
            .map(|_| {
                scope.spawn(|| {
                    start.wait();
                    registry.load(&path).unwrap().device_id
                })
            })
            .collect();
        let ids: Vec<_> = workers
            .into_iter()
            .map(|worker| worker.join().unwrap())
            .collect();
        assert!(ids.iter().all(|id| id == &ids[0]));
        assert_eq!(
            registry.open().get_value::<String, _>(DEVICE_ID).unwrap(),
            ids[0]
        );
    });
}

#[test]
fn test_build_rejects_the_desktop_identifier_before_opening_identity_storage() {
    let directory = tempdir().unwrap();
    let path = directory.path().join("installation.json");
    assert!(load(&path, DESKTOP_IDENTIFIER).is_err());
    assert_eq!(fs::read_dir(directory.path()).unwrap().count(), 0);
}
