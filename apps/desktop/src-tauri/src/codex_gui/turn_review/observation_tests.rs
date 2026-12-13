use super::*;
use crate::codex_gui::worktree_observation::Baseline;
use std::fs;
use tempfile::tempdir;

fn start(path: &Path) -> Baseline {
    Baseline::start(path.to_str().unwrap()).unwrap()
}

#[test]
fn concurrent_turns_cannot_claim_each_others_changes_after_either_finishes() {
    let root = tempdir().unwrap();
    let cwd = root.path();
    let first = start(cwd);
    let second = start(&cwd.join("."));
    fs::write(cwd.join("foreign"), "other turn").unwrap();
    assert!(first.observe().paths.is_empty());
    assert!(second.observe().paths.is_empty());
    assert!(second.finish().paths.is_empty());
    let third = start(cwd);
    assert!(first.finish().paths.is_empty());
    fs::write(cwd.join("later"), "still ambiguous").unwrap();
    assert!(third.finish().paths.is_empty());

    let next = start(cwd);
    fs::write(cwd.join("command"), "from shell").unwrap();
    assert_eq!(next.observe().paths, ["command"]);
    assert_eq!(next.finish().paths, ["command"]);
}

#[test]
fn a_confirmed_shell_edit_survives_an_overlap_until_another_writer_changes_its_contents() {
    let root = tempdir().unwrap();
    let cwd = root.path();
    let mut first = start(cwd);
    assert!(first.changed().is_none());
    fs::write(cwd.join("own"), "from shell").unwrap();
    fs::write(cwd.join("both"), "own version").unwrap();
    let changed = first.changed().unwrap();
    first.mark_saved(changed);
    assert!(first.changed().is_none());
    let peer = start(cwd);
    fs::write(cwd.join("foreign"), "peer only").unwrap();
    fs::write(cwd.join("both"), "peer version").unwrap();
    let changed = first.changed().unwrap();
    assert_eq!(changed.paths, ["own"]);
    assert!(!json!(changed).to_string().contains("peer"));
    first.mark_saved(changed);
    assert!(peer.finish().paths.is_empty());
    assert!(first.changed().is_none());
    assert_eq!(first.finish().paths, ["own"]);
}

#[test]
fn simultaneous_parent_and_child_scans_only_exclude_the_shared_subtree() {
    let root = tempdir().unwrap();
    let cwd = root.path();
    let child = cwd.join("shared");
    fs::create_dir(&child).unwrap();
    let nested = start(&child);
    let parent = start(cwd);
    fs::write(child.join("foreign"), "other turn").unwrap();
    fs::write(cwd.join("shared.txt"), "outside child").unwrap();
    let live = json!(parent.observe());
    assert_eq!(live["paths"], json!(["shared.txt"]));
    assert_eq!(live["previews"].as_array().unwrap().len(), 1);
    assert_eq!(live["previews"][0]["path"], "shared.txt");
    assert!(!live.to_string().contains("foreign"));
    assert_eq!(live["complete"], false);
    assert!(nested.finish().paths.is_empty());
    assert_eq!(json!(parent.finish()), live);
}

fn timeline(home: &Path) -> Connection {
    let history = Connection::open(home.join("thread_history_3.sqlite")).unwrap();
    history.execute_batch(
        "CREATE TABLE thread_turns(thread_id TEXT, turn_id TEXT, started_at INTEGER, completed_at INTEGER);
         INSERT INTO thread_turns VALUES ('analysis','one',20,40),('writer','two',10,50),
             ('analysis','after',50,60),('other','one',20,40);",
    ).unwrap();
    history
}

fn legacy(home: &Path) -> Connection {
    let db = open(home).unwrap();
    db.execute_batch(
        "INSERT INTO turns(thread,turn,cwd,started,finished) VALUES
         ('analysis','one','/project',1,1),('writer','two','/project',1,1),
         ('analysis','after','/project',1,1),('other','one','/project-copy',1,1);
         UPDATE turns SET diff='own patch' WHERE thread='writer';",
    )
    .unwrap();
    let observation = json!({"paths":["shared/a","b"],"complete":true,
        "previews":[{"path":"shared/a","diff":"foreign"},{"path":"b","diff":"content"}]});
    db.execute(
        "INSERT INTO observations SELECT thread,turn,?1 FROM turns",
        [observation.to_string()],
    )
    .unwrap();
    db
}

fn read(home: &Path, thread: &str, paged: bool) -> Value {
    let mut history = json!({"id":thread,"turns":[{"id":"one"},{"id":"two"},{"id":"after"}]});
    let load = if paged { restore_page } else { restore };
    load(home, &mut history).unwrap();
    history["turns"].take()
}

#[test]
fn cached_and_full_history_filter_overlaps_without_changing_recorded_edits_or_other_turns() {
    let root = tempdir().unwrap();
    let home = root.path();
    let _db = legacy(home);
    // Populate the old page cache when no timeline is available.
    let initial = read(home, "analysis", true);
    let original = &initial[0]["workspaceObservation"];
    assert_eq!(original["paths"], json!(["shared/a", "b"]));
    let _history = timeline(home);
    for paged in [true, false] {
        let turns = read(home, "analysis", paged);
        assert_eq!(turns[0]["workspaceObservation"]["paths"], json!([]));
        assert!(!turns[0].to_string().contains("foreign"));
        assert_eq!(&turns[2]["workspaceObservation"], original);
        assert_eq!(
            &read(home, "other", paged)[0]["workspaceObservation"],
            original
        );
        let writer = &read(home, "writer", paged)[1];
        assert_eq!(writer["workspaceObservation"]["paths"], json!([]));
        assert_eq!(writer["reviewIncomplete"], false);
        if paged {
            assert_eq!(writer["reviewDeferred"], "net");
        } else {
            assert_eq!(writer["diff"], "own patch");
        }
    }
}

#[test]
fn legacy_filter_keeps_unrelated_paths_and_leaves_new_observations_alone() {
    let root = tempdir().unwrap();
    let home = root.path();
    let db = legacy(home);
    let _history = timeline(home);
    db.execute(
        "UPDATE turns SET cwd='/project/shared' WHERE thread='writer'",
        [],
    )
    .unwrap();
    let turn = &read(home, "analysis", true)[0];
    assert_eq!(turn["workspaceObservation"]["paths"], json!(["b"]));
    assert!(!turn.to_string().contains("foreign"));
    let checked = json!({"paths":["shared/already-checked"],"complete":true});
    save_observation(home, ["analysis", "one"], &checked).unwrap();
    for paged in [true, false] {
        assert_eq!(
            read(home, "analysis", paged)[0]["workspaceObservation"],
            checked
        );
    }
}
