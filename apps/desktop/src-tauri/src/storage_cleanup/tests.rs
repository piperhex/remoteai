use super::*;
use crate::codex_gui::releases::entrypoint;
use models::{Category, Snapshot};
use std::{
    fs,
    path::{Path, PathBuf},
};

fn age(path: &Path) {
    let old = SystemTime::now() - files::RETENTION - Duration::from_secs(3600);
    filetime::set_file_mtime(path, filetime::FileTime::from_system_time(old)).unwrap();
}

fn write(root: &Path, name: &str, data: &[u8]) {
    let path = root.join(name);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(&path, data).unwrap();
    age(&path);
}

fn binary(root: &Path, version: &str) -> PathBuf {
    root.join("codex-cli").join(version).join(entrypoint())
}

fn package(root: &Path, version: &str) {
    let directory = root.join("codex-cli").join(version);
    write(&directory, entrypoint(), b"binary");
    age(&directory.join("bin"));
    age(&directory);
}

fn fixture() -> tempfile::TempDir {
    let root = tempfile::tempdir().unwrap();
    for version in ["1.0.0", "2.0.0", "3.0.0", "4.0.0"] {
        package(root.path(), version);
    }
    write(
        root.path(),
        "codex-cli/installed.json",
        br#"{"version":"3.0.0"}"#,
    );
    write(
        root.path(),
        "codex-cli/pending.json",
        br#"{"version":"4.0.0"}"#,
    );
    write(root.path(), "settings.tmp-4294967294-1", b"temporary");
    write(root.path(), "settings.json", b"keep preferences");
    write(root.path(), "accounts/auth.json", b"keep account");
    write(root.path(), "proxy-history/history.db", b"keep history");
    write(
        root.path(),
        "logs/local-proxy-diagnostics.jsonl.old",
        b"old log",
    );
    write(
        root.path(),
        "logs/local-proxy-diagnostics.jsonl",
        b"keep current log",
    );
    root
}

fn processes() -> scan::Processes {
    scan::Processes {
        pids: HashSet::new(),
        executables: Vec::new(),
        unknown_codex: false,
        unknown_names: HashSet::new(),
    }
}

fn execute(snapshot: Snapshot, request: &Request) -> Result<Outcome, Error> {
    super::execute_with_processes(snapshot, request, &processes())
}

fn snapshot(root: &Path) -> Snapshot {
    let (candidates, _) = scan::collect(root, &processes()).unwrap();
    Snapshot {
        id: "scan".into(),
        root: root.into(),
        created: SystemTime::now(),
        candidates,
    }
}

#[test]
fn automatic_cleanup_removes_even_recent_and_previous_unused_packages() {
    let fixture = fixture();
    let root = fixture.path();
    let cli = root.join("codex-cli");
    package(root, "0.8.0");
    package(root, "0.9.0");
    write(&cli, "pending.json", br#"{"version":"0.9.0","size":42}"#);
    write(&cli, "0.7.0", b"unrelated file");
    write(&cli, "0.6.0/notes", b"unrelated directory");
    age(&cli.join("0.6.0"));
    write(&cli, "2.9.0", b"not a fallback");
    package(root, "2.8.0");
    write(&cli, "2.8.0/.codex-installing", b"");
    age(&cli.join("2.8.0"));
    package(root, "1.5.0");
    fs::write(binary(root, "1.5.0"), b"recent activity").unwrap();

    let state = State::default();
    let updates = CliUpdateState::default();
    let result = automatic::clean(root, &state, &updates).unwrap();
    assert_eq!(result.removed_files, 4);
    assert_eq!(result.freed_bytes, 18 + b"recent activity".len() as u64);
    for version in ["0.8.0", "1.0.0", "1.5.0", "2.0.0"] {
        assert!(!cli.join(version).exists());
    }
    for version in ["0.9.0", "2.8.0", "3.0.0", "4.0.0"] {
        assert!(binary(root, version).is_file(), "{version}");
    }
    for name in [
        "codex-cli/0.7.0",
        "codex-cli/0.6.0/notes",
        "codex-cli/2.9.0",
        "settings.tmp-4294967294-1",
        "logs/local-proxy-diagnostics.jsonl.old",
        "accounts/auth.json",
        "proxy-history/history.db",
    ] {
        assert!(root.join(name).is_file(), "{name}");
    }
    let repeated = automatic::clean(root, &state, &updates).unwrap();
    assert_eq!(repeated.removed_files, 0);
}

#[test]
fn automatic_cleanup_defers_to_manual_scans_and_update_locks() {
    let fixture = fixture();
    let root = fixture.path();
    let updates = CliUpdateState::default();
    let (candidates, _) = scan::collect(root, &scan::Processes::read()).unwrap();
    let state = State(Mutex::new(Some(Snapshot {
        id: "manual".into(),
        created: SystemTime::now(),
        root: root.into(),
        candidates,
    })));
    let clean = || automatic::clean(root, &state, &updates);
    assert!(matches!(clean(), Err(Error::Busy)));
    {
        let mut snapshot = state.0.lock().unwrap();
        let snapshot = snapshot.as_mut().unwrap();
        assert_eq!(snapshot.id, "manual");
        snapshot.created = SystemTime::now() - SCAN_LIFETIME - Duration::from_secs(1);
    }
    assert!(matches!(
        updates.with_cleanup_guard(clean),
        Err(Error::Busy)
    ));
    assert!(binary(root, "1.0.0").is_file());
    assert_eq!(clean().unwrap().removed_files, 2);
}

#[test]
fn automatic_cleanup_requires_valid_records_and_a_complete_current_package() {
    let fixture = fixture();
    let root = fixture.path();
    let clean = || automatic::clean(root, &State::default(), &CliUpdateState::default());
    write(root, "codex-cli/pending.json", b"broken");
    assert!(matches!(clean(), Err(Error::Unavailable)));
    fs::remove_file(root.join("codex-cli/pending.json")).unwrap();
    fs::write(binary(root, "3.0.0"), b"").unwrap();
    assert!(matches!(clean(), Err(Error::Unavailable)));
    package(root, "3.0.0");
    write(root, "codex-cli/3.0.0/.codex-installing", b"");
    assert!(matches!(clean(), Err(Error::Unavailable)));
    write(root, "codex-cli/installed.json", br#"{"version":"5.0.0"}"#);
    assert!(matches!(clean(), Err(Error::Unavailable)));
    assert!(binary(root, "1.0.0").is_file());
}

#[test]
fn automatic_cleanup_waits_for_a_running_version_to_exit() {
    use std::process::{Command, Stdio};

    let fixture = fixture();
    let root = fixture.path();
    let executable = binary(root, "1.0.0");
    write(root, "codex-cli/1.0.0/resource", b"required while running");
    age(&root.join("codex-cli/1.0.0"));
    #[cfg(windows)]
    let program = PathBuf::from(std::env::var_os("SystemRoot").unwrap()).join("System32/sort.exe");
    #[cfg(unix)]
    let program = "/bin/cat";
    fs::copy(program, &executable).unwrap();
    age(&executable);
    age(executable.parent().unwrap());
    let mut child = Command::new(&executable)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .spawn()
        .unwrap();
    let state = State::default();
    let updates = CliUpdateState::default();
    let result = automatic::clean(root, &state, &updates);
    assert!(child.try_wait().unwrap().is_none());
    assert!(child.wait().unwrap().success());
    let result = result.unwrap();
    assert_eq!(result.removed_files, 1);
    assert!(!binary(root, "2.0.0").exists());
    assert_eq!(result.failed_files, 0);
    assert!(executable.is_file());
    assert!(root.join("codex-cli/1.0.0/resource").is_file());
    let after_exit = automatic::clean(root, &state, &updates).unwrap();
    assert_eq!(after_exit.removed_files, 2);
    assert!(!executable.exists());
}

#[test]
fn partial_cleanup_keeps_the_entrypoint_for_a_later_retry() {
    let fixture = fixture();
    let root = fixture.path();
    package(root, "0.5.0");
    let version = root.join("codex-cli/1.0.0");
    write(&version, "resource", b"original");
    age(&version);
    let (before, _) = scan::collect(root, &scan::Processes::read()).unwrap();
    write(&version, "resource", b"changed after scan");
    age(&version);
    let (fresh, _) = scan::collect(root, &scan::Processes::read()).unwrap();
    let versions: Vec<_> = before
        .into_iter()
        .filter(|item| item.category == Category::OldCli)
        .collect();
    let result = remove_candidates(root, &versions, &fresh);
    assert_eq!(result.skipped_files, 2);
    assert!(binary(root, "1.0.0").is_file());
    assert!(version.join("resource").is_file());
    assert!(!root.join("codex-cli/0.5.0").exists());
    let retry = automatic::clean(root, &State::default(), &CliUpdateState::default()).unwrap();
    assert_eq!(retry.removed_files, 3);
    assert!(!version.exists());
}

#[test]
fn cleanup_preserves_user_data_current_pending_and_previous_versions() {
    let root = fixture();
    let scanned = snapshot(root.path());
    let result = execute(
        scanned,
        &Request {
            scan_id: "scan".into(),
            categories: models::CATEGORIES.into(),
        },
    )
    .unwrap();
    assert_eq!(result.removed_files, 3);
    assert_eq!(result.freed_bytes, 22);
    assert!(!root.path().join("codex-cli/1.0.0").exists());
    for version in ["2.0.0", "3.0.0", "4.0.0"] {
        assert!(binary(root.path(), version).is_file());
    }
    for name in [
        "settings.json",
        "accounts/auth.json",
        "proxy-history/history.db",
        "logs/local-proxy-diagnostics.jsonl",
    ] {
        assert!(root.path().join(name).exists(), "{name}");
    }
}

#[test]
fn running_versions_live_temporary_files_and_unknown_processes_are_protected() {
    let root = fixture();
    let mut active = processes();
    active
        .executables
        .push(binary(root.path(), "1.0.0").canonicalize().unwrap());
    active.pids.insert(4294967294);
    let (found, _) = scan::collect(root.path(), &active).unwrap();
    assert!(found.iter().all(|item| item.category == Category::Logs));
    active.executables.clear();
    active.unknown_codex = true;
    let (_, groups) = scan::collect(root.path(), &active).unwrap();
    assert_eq!(groups[0].skipped, 1);
}

#[test]
fn inaccessible_processes_protect_only_versions_containing_their_executable_name() {
    let root = fixture();
    let mut active = processes();
    active
        .unknown_names
        .insert("codex-windows-sandbox-service.exe".into());
    let (found, _) = scan::collect(root.path(), &active).unwrap();
    assert!(found.iter().any(|item| item.category == Category::OldCli));
    active
        .unknown_names
        .insert(format!("codex{}", std::env::consts::EXE_SUFFIX));
    let (found, groups) = scan::collect(root.path(), &active).unwrap();
    assert!(found.iter().all(|item| item.category != Category::OldCli));
    assert_eq!(groups[0].skipped, 1);
}

#[test]
fn only_selected_unchanged_files_from_the_scan_are_removed() {
    let root = fixture();
    let scanned = snapshot(root.path());
    fs::write(
        root.path().join("settings.tmp-4294967294-1"),
        b"changed since scan",
    )
    .unwrap();
    write(
        root.path(),
        "settings.tmp-4294967294-2",
        b"created after scan",
    );
    let result = execute(
        scanned,
        &Request {
            scan_id: "scan".into(),
            categories: vec![Category::Temporary],
        },
    )
    .unwrap();
    assert_eq!(result.removed_files, 0);
    assert_eq!(result.skipped_files, 1);
    assert!(root.path().join("settings.tmp-4294967294-2").exists());
    assert!(binary(root.path(), "1.0.0").exists());
}

#[test]
fn malformed_install_record_and_fresh_versions_are_never_guessed() {
    let root = fixture();
    fs::write(root.path().join("codex-cli/installed.json"), b"broken").unwrap();
    let (found, groups) = scan::collect(root.path(), &processes()).unwrap();
    assert!(found.iter().all(|item| item.category != Category::OldCli));
    assert_eq!(groups[0].skipped, 1);
    write(
        root.path(),
        "codex-cli/installed.json",
        br#"{"version":"3.0.0"}"#,
    );
    fs::write(binary(root.path(), "1.0.0"), b"recent activity").unwrap();
    let (found, _) = scan::collect(root.path(), &processes()).unwrap();
    assert!(found.iter().all(|item| item.category != Category::OldCli));
}

#[test]
fn invalid_categories_and_outside_paths_are_rejected() {
    assert!(serde_json::from_value::<Request>(serde_json::json!({
        "scanId": "id", "categories": ["../../accounts"] }))
    .is_err());
    let root = fixture();
    assert!(files::metadata(root.path(), &root.path().join("../outside")).is_err());
    assert!(execute(
        snapshot(root.path()),
        &Request {
            scan_id: "scan".into(),
            categories: vec![Category::Logs, Category::Logs]
        }
    )
    .is_err());
}

#[test]
fn scans_are_bound_to_the_id_expire_and_cannot_be_replayed() {
    let root = fixture();
    let mut current = Some(snapshot(root.path()));
    let mut request = Request {
        scan_id: "wrong".into(),
        categories: vec![Category::Temporary],
    };
    assert!(matches!(
        take_snapshot(&mut current, &request),
        Err(Error::Expired)
    ));
    assert!(current.is_some());
    request.scan_id = "scan".into();
    current.as_mut().unwrap().created = SystemTime::now() - SCAN_LIFETIME - Duration::from_secs(1);
    assert!(matches!(
        take_snapshot(&mut current, &request),
        Err(Error::Expired)
    ));
    current = Some(snapshot(root.path()));
    assert!(take_snapshot(&mut current, &request).is_ok());
    assert!(matches!(
        take_snapshot(&mut current, &request),
        Err(Error::Expired)
    ));
    assert!(root.path().join("settings.tmp-4294967294-1").exists());
}

#[test]
fn replaced_directory_link_cannot_redirect_deletion() {
    let root = fixture();
    let outside = tempfile::tempdir().unwrap();
    let executable = format!("codex{}", std::env::consts::EXE_SUFFIX);
    write(outside.path(), &executable, b"external data");
    let scanned = snapshot(root.path());
    let bin = root.path().join("codex-cli/1.0.0/bin");
    fs::remove_file(bin.join(&executable)).unwrap();
    fs::remove_dir(&bin).unwrap();
    #[cfg(windows)]
    {
        let status = std::process::Command::new("cmd")
            .args(["/D", "/C", "mklink", "/J"])
            .arg(bin.to_string_lossy().replace('/', "\\"))
            .arg(outside.path().to_string_lossy().replace('/', "\\"))
            .output()
            .unwrap();
        assert!(
            status.status.success(),
            "{} {}",
            String::from_utf8_lossy(&status.stdout),
            String::from_utf8_lossy(&status.stderr)
        );
    }
    #[cfg(unix)]
    std::os::unix::fs::symlink(outside.path(), &bin).unwrap();
    assert!(files::metadata(root.path(), &bin.join(&executable)).is_err());
    let outcome = execute(
        scanned,
        &Request {
            scan_id: "scan".into(),
            categories: vec![Category::OldCli],
        },
    )
    .unwrap();
    assert_eq!(outcome.removed_files, 0);
    assert_eq!(
        fs::read(outside.path().join(&executable)).unwrap(),
        b"external data"
    );
    // Remove only the fixture link, leaving the target untouched.
    #[cfg(windows)]
    fs::remove_dir(bin).unwrap();
    #[cfg(unix)]
    fs::remove_file(bin).unwrap();
}

#[cfg(windows)]
#[test]
#[ignore = "Runs the real Tauri update worker with a GitHub release check in a separate test process"]
fn startup_activates_the_cached_package_before_automatic_cleanup() {
    let fixture = fixture();
    let root = fixture.path();
    fs::write(binary(root, "3.0.0"), b"just installed").unwrap();
    write(
        root,
        "codex-cli/pending.json",
        br#"{"version":"4.0.0","size":42}"#,
    );
    let mut context = tauri::generate_context!();
    context.config_mut().identifier = "dev.codex.switch.cleanup-test".into();
    context.config_mut().app.windows.clear();
    let app = tauri::Builder::default()
        .any_thread()
        .manage(tauri::path::AppDataDirectory(root.into()))
        .manage(State::default())
        .manage(CliUpdateState::default())
        .manage(crate::codex_gui::GuiState::default())
        .manage(crate::codex_gui::web::WebEventState::default())
        .build(context)
        .unwrap();
    assert_eq!(app.path().app_data_dir().unwrap(), root);
    crate::codex_gui::releases::updates::start_with_interval(app.handle(), Duration::from_secs(1));
    let deadline = std::time::Instant::now() + Duration::from_secs(45);
    while ["1.0.0", "2.0.0", "3.0.0"]
        .iter()
        .any(|version| root.join("codex-cli").join(version).exists())
    {
        assert!(
            std::time::Instant::now() < deadline,
            "startup cleanup timed out"
        );
        std::thread::sleep(Duration::from_millis(100));
    }
    let entries = fs::read_dir(root.join("codex-cli")).unwrap();
    assert_eq!(
        entries
            .filter(|entry| entry.as_ref().unwrap().path().is_dir())
            .count(),
        1
    );
    assert!(binary(root, "4.0.0").is_file());
    assert!(root.join("settings.tmp-4294967294-1").is_file());

    // A second activation proves the preceding update cycle has fully finished.
    for version in ["5.0.0", "6.0.0"] {
        package(root, version);
        let pending = serde_json::json!({ "version": version, "size": 42 });
        write(
            root,
            "codex-cli/pending.json",
            pending.to_string().as_bytes(),
        );
        let deadline = std::time::Instant::now() + Duration::from_secs(45);
        loop {
            let installed = fs::read(root.join("codex-cli/installed.json")).unwrap();
            if serde_json::from_slice::<serde_json::Value>(&installed).unwrap()["version"]
                == version
            {
                break;
            }
            assert!(std::time::Instant::now() < deadline, "update timed out");
            std::thread::sleep(Duration::from_millis(100));
        }
    }
    assert!(binary(root, "4.0.0").is_file());
}

#[test]
#[ignore = "Explicit read-only audit; requires REMOTEAI_CLEANUP_AUDIT_ROOT"]
fn audit_storage_read_only() {
    let root = std::path::PathBuf::from(std::env::var_os("REMOTEAI_CLEANUP_AUDIT_ROOT").unwrap());
    let (_, groups) = scan::collect(&root, &scan::Processes::read()).unwrap();
    println!("{}", serde_json::to_string(&groups).unwrap());
}
