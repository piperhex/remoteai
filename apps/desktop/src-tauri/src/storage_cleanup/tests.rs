use super::*;
use models::{Category, Snapshot};
use std::{fs, path::Path};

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

fn fixture() -> tempfile::TempDir {
    let root = tempfile::tempdir().unwrap();
    for version in ["1.0.0", "2.0.0", "3.0.0", "4.0.0"] {
        write(
            root.path(),
            &format!("codex-cli/{version}/bin/codex.exe"),
            b"binary",
        );
        age(&root.path().join(format!("codex-cli/{version}/bin")));
        age(&root.path().join(format!("codex-cli/{version}")));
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
    for name in [
        "codex-cli/2.0.0/bin/codex.exe",
        "codex-cli/3.0.0/bin/codex.exe",
        "codex-cli/4.0.0/bin/codex.exe",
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
        .push(root.path().join("codex-cli/1.0.0/bin/codex.exe"));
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
    active.unknown_names.insert("codex.exe".into());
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
    assert!(root.path().join("codex-cli/1.0.0/bin/codex.exe").exists());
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
    fs::write(
        root.path().join("codex-cli/1.0.0/bin/codex.exe"),
        b"recent activity",
    )
    .unwrap();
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
    write(outside.path(), "codex.exe", b"external data");
    let scanned = snapshot(root.path());
    let bin = root.path().join("codex-cli/1.0.0/bin");
    fs::remove_file(bin.join("codex.exe")).unwrap();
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
    assert!(files::metadata(root.path(), &bin.join("codex.exe")).is_err());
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
        fs::read(outside.path().join("codex.exe")).unwrap(),
        b"external data"
    );
    // Remove only the fixture link, leaving the target untouched.
    #[cfg(windows)]
    fs::remove_dir(bin).unwrap();
    #[cfg(unix)]
    fs::remove_file(bin).unwrap();
}

#[test]
#[ignore = "Explicit read-only audit; requires REMOTEAI_CLEANUP_AUDIT_ROOT"]
fn audit_storage_read_only() {
    let root = std::path::PathBuf::from(std::env::var_os("REMOTEAI_CLEANUP_AUDIT_ROOT").unwrap());
    let (_, groups) = scan::collect(&root, &scan::Processes::read()).unwrap();
    println!("{}", serde_json::to_string(&groups).unwrap());
}
