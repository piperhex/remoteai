use super::*;
use crate::{Manager, Request};
use std::sync::mpsc;
use std::time::{Duration, Instant};

#[test]
fn no_download_parameters_or_shell_fragments_in_install_command() {
    let input = r#"{"action":"installAdb"}"#;
    assert!(matches!(
        serde_json::from_str(input),
        Ok(Request::InstallAdb {})
    ));
    for field in ["url", "target", "platform", "path", "command", "checksum"] {
        let value = serde_json::json!({"action": "installAdb", (field): "untrusted"});
        assert!(serde_json::from_value::<Request>(value).is_err());
    }
    let manager = Manager::default();
    manager.shutdown();
    assert!(matches!(
        manager.request(Request::InstallAdb {}),
        Err(Error::Closed)
    ));
}

fn wait_for(installer: &Installer, expected: AdbInstall) {
    let deadline = Instant::now() + Duration::from_secs(5);
    while *installer.0.lock() != expected {
        assert!(Instant::now() < deadline, "expected {expected:?}");
        thread::sleep(Duration::from_millis(5));
    }
}

#[test]
fn shares_progress_without_queueing_duplicate_downloads_and_allows_retry() {
    let installer = Installer::default();
    let (send, receive) = mpsc::channel();
    installer
        .launch(move |status| {
            receive.recv_timeout(Duration::from_secs(5)).unwrap();
            *status.lock() = Installing;
            receive.recv_timeout(Duration::from_secs(5)).unwrap();
            Err(AdbInstall::VerificationFailed)
        })
        .unwrap();
    assert_eq!(*installer.0.lock(), Downloading);
    let (duplicate, received) = mpsc::channel();
    for phase in [Downloading, Installing] {
        wait_for(&installer, phase);
        let duplicate = duplicate.clone();
        installer
            .launch(move |_| {
                duplicate.send(()).unwrap();
                Ok(())
            })
            .unwrap();
        send.send(()).unwrap();
    }
    drop(duplicate);
    wait_for(&installer, AdbInstall::VerificationFailed);
    assert_eq!(
        received.recv_timeout(Duration::from_secs(1)),
        Err(mpsc::RecvTimeoutError::Disconnected)
    );
    installer.launch(|_| Ok(())).unwrap();
    wait_for(&installer, Available);
}

#[test]
fn incomplete_installations_are_not_discoverable() {
    let Some(package) = package() else { return };
    let temp = tempfile::tempdir().unwrap();
    let dir = temp.path();
    assert!(executable(package, dir).is_none());
    fs::write(dir.join(adb::EXECUTABLE), b"partial").unwrap();
    assert!(executable(package, dir).is_none());
    for file in package.files {
        let path = dir.join(file);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, b"test").unwrap();
    }
    assert_eq!(executable(package, dir).unwrap(), dir.join(adb::EXECUTABLE));
}

#[test]
fn invalid_package_does_not_publish_or_remove_an_existing_directory() {
    let Some(package) = package() else { return };
    let temp = tempfile::tempdir().unwrap();
    let target = temp.path().join("tools");
    fs::create_dir(&target).unwrap();
    fs::write(target.join("keep"), "existing").unwrap();
    assert_eq!(
        install(package, &target, b"invalid"),
        Err(AdbInstall::VerificationFailed)
    );
    assert_eq!(fs::read_to_string(target.join("keep")).unwrap(), "existing");
    assert_eq!(fs::read_dir(temp.path()).unwrap().count(), 1);
    assert!(executable(package, &target).is_none());
}

#[test]
#[ignore = "Downloads the official package to a temporary directory and runs only adb version"]
fn live_install_uses_a_staged_verified_adb_and_no_system_paths() {
    let package = package().unwrap();
    let temp = tempfile::tempdir().unwrap();
    let target = temp.path().join("Remote AI 用户").join("platform-tools");
    let status = Mutex::new(Downloading);
    let missing = adb::command_at(&target.join(adb::EXECUTABLE));
    provision(package, &target, missing, &status).unwrap();
    assert_eq!(*status.lock(), Installing);
    let adb = executable(package, &target).unwrap();
    adb::verify_version(adb::command_at(&adb)).unwrap();
    let metadata = fs::read_to_string(target.join("source.properties")).unwrap();
    assert!(metadata
        .lines()
        .any(|line| line == format!("Pkg.Revision={VERSION}")));
    assert!(!target.join("fastboot").exists() && !target.join("fastboot.exe").exists());
    let other = temp.path().join("must-not-be-created");
    *status.lock() = Available;
    provision(package, &other, adb::command_at(&adb), &status).unwrap();
    assert_eq!(*status.lock(), Available);
    assert!(!other.exists());
    fs::remove_file(&adb).unwrap();
    fs::write(target.join("keep"), "existing").unwrap();
    assert!(executable(package, &target).is_none());
    provision(package, &target, adb::command_at(&adb), &status).unwrap();
    assert_eq!(executable(package, &target).unwrap(), adb);
    let previous = fs::read_dir(target.parent().unwrap())
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .find(|path| path.join("keep").exists())
        .unwrap();
    assert_ne!(previous, target);
    assert_eq!(
        fs::read_to_string(previous.join("keep")).unwrap(),
        "existing"
    );
}
