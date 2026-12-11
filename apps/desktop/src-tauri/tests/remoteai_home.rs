//! Run the shipped migration executable against an isolated desktop profile.
use remoteai_home::{Programs, Registry};
use rusqlite::Connection;
use std::{
    env, fs,
    path::{Path, PathBuf},
    thread,
    time::{Duration, Instant},
};

const RESTART_MARKER: &str = "CSW_HOME_MIGRATION_TEST_RESTART";

fn switched(marker: &Path) {
    let start = Instant::now();
    while !marker.is_file() {
        assert!(
            start.elapsed() < Duration::from_secs(20),
            "desktop was not relaunched"
        );
        thread::sleep(Duration::from_millis(25));
    }
    fs::remove_file(marker).unwrap();
}

#[test]
fn independent_helper_waits_for_exit_preserves_data_and_cleans_only_the_selected_history() {
    if let Some(marker) = env::var_os(RESTART_MARKER) {
        fs::write(marker, "restarted").unwrap();
        return;
    }
    let tmp = tempfile::tempdir().unwrap();
    let base = remoteai_home::plain(&tmp.path().canonicalize().unwrap());
    let marker = base.join("restarted");
    env::set_var(RESTART_MARKER, &marker);
    let registry = Registry::in_directory(&base);
    let programs = Programs {
        migrator: PathBuf::from(env!("CARGO_BIN_EXE_remoteai-home-migrator")),
        desktop: env::current_exe().unwrap(),
    };
    let app = registry.start(&programs).unwrap().unwrap();
    let old = app.home.clone();
    let copied = base.join("copied");
    let fresh = base.join("fresh");
    for path in [&copied, &fresh, &old.join(".codex")] {
        fs::create_dir_all(path).unwrap();
    }
    let data = old.join("account.data");
    fs::write(&data, "account").unwrap();
    let db = populate_agent_home(&old);
    assert!(registry
        .request(&old.join(".codex"), true, &programs)
        .is_err());
    fs::write(copied.join("other"), "keep").unwrap();
    assert!(registry.request(&copied, true, &programs).is_err());
    fs::remove_file(copied.join("other")).unwrap();
    registry.request(&copied, true, &programs).unwrap();
    assert_eq!(registry.location().unwrap().current, old);
    fs::write(old.join("shutdown"), "last write").unwrap();
    drop(app);
    switched(&marker);
    drop(db);
    assert_eq!(
        fs::read_to_string(copied.join("shutdown")).unwrap(),
        "last write"
    );
    assert_eq!(fs::read_to_string(&data).unwrap(), "account");
    check_agent_home(&copied);
    let app = registry.start(&programs).unwrap().unwrap();
    assert_eq!(app.home, copied);
    registry.request(&fresh, false, &programs).unwrap();
    drop(app);
    switched(&marker);
    let state = registry.location().unwrap();
    assert_eq!(state.current, fresh);
    assert!(!fresh.join("account.data").exists());
    assert_eq!(state.history.len(), 2);
    fs::write(old.join("added later"), "keep").unwrap();
    let original_time =
        filetime::FileTime::from_last_modification_time(&fs::metadata(&data).unwrap());
    fs::write(&data, "changed").unwrap();
    filetime::set_file_mtime(&data, original_time).unwrap();
    registry.clean(state.history[0].id).unwrap();
    assert!(data.exists() && old.join("added later").exists());
    assert!(!old.join("shutdown").exists());
    assert!(copied.join("account.data").is_file());
    assert!(registry.clean(state.history[0].id).is_err());
    assert_failed_change(&registry, &programs, &fresh, &marker);
    env::remove_var(RESTART_MARKER);
}

fn populate_agent_home(old: &Path) -> Connection {
    let db = Connection::open(old.join(".codex/state_5.sqlite")).unwrap();
    db.execute_batch(
        "PRAGMA journal_mode=WAL; CREATE TABLE threads (id TEXT, rollout_path TEXT, cwd TEXT);",
    )
    .unwrap();
    db.execute(
        "INSERT INTO threads VALUES ('t', ?1, ?2)",
        [
            old.join(".codex/log").to_str().unwrap(),
            old.join("workspace").to_str().unwrap(),
        ],
    )
    .unwrap();
    fs::write(
        old.join("agent-hub-home.json"),
        serde_json::json!({
            "current":old.join(".codex"), "history":[], "failed":false, "pending":null
        })
        .to_string(),
    )
    .unwrap();
    db
}

fn check_agent_home(copied: &Path) {
    let db = Connection::open(copied.join(".codex/state_5.sqlite")).unwrap();
    let (rollout, cwd): (String, String) = db
        .query_row("SELECT rollout_path, cwd FROM threads", [], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })
        .unwrap();
    assert_eq!(Path::new(&rollout), copied.join(".codex/log"));
    assert_eq!(Path::new(&cwd), copied.join("workspace"));
    drop(db);
    let cfg: serde_json::Value =
        serde_json::from_slice(&fs::read(copied.join("agent-hub-home.json")).unwrap()).unwrap();
    assert_eq!(cfg["current"].as_str(), copied.join(".codex").to_str());
}

fn assert_failed_change(registry: &Registry, programs: &Programs, fresh: &Path, marker: &Path) {
    let app = registry.start(programs).unwrap().unwrap();
    let broken = fresh.parent().unwrap().join("changed-target");
    fs::create_dir(&broken).unwrap();
    registry.request(&broken, true, programs).unwrap();
    fs::write(broken.join("new file"), "keep").unwrap();
    drop(app);
    switched(marker);
    let state = registry.location().unwrap();
    assert!(state.failed);
    assert_eq!(state.current, fresh);
    assert_eq!(state.history.len(), 1);
    assert_eq!(fs::read_to_string(broken.join("new file")).unwrap(), "keep");
}
