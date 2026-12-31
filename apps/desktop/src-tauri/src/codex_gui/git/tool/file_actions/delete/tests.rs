use super::{Action, Changes, GitError, IndexTransaction, Pending, Plan};
use crate::codex_gui::git::{
    output,
    tool::{changes, file_actions, tests::Repo, SelectedFile},
};
use std::{
    fs,
    io::Write,
    process::Stdio,
    sync::mpsc::sync_channel,
    thread,
    time::{Duration, UNIX_EPOCH},
};

fn pair() -> Repo {
    let repo = Repo::new(true);
    repo.write("first.txt", "first\n");
    repo.write("second.txt", "second\n");
    repo.git(&["add", "."]);
    repo
}

fn selection(current: &Changes) -> Vec<SelectedFile> {
    current
        .files
        .iter()
        .map(|file| SelectedFile {
            path: file.path.clone(),
            version: file.version.clone(),
        })
        .collect()
}

fn overwrite_preserving_mtime(path: &std::path::Path, text: &str) {
    let before = path.metadata().unwrap();
    assert_eq!(before.len(), text.len() as u64);
    fs::write(path, text).unwrap();
    fs::File::options()
        .write(true)
        .open(path)
        .unwrap()
        .set_modified(before.modified().unwrap())
        .unwrap();
}

fn prepared<'a>(
    repo: &'a Repo,
    tx: &'a IndexTransaction,
    current: &'a Changes,
    action: Action,
) -> Pending<'a> {
    let mut paths: Vec<_> = current.files.iter().map(|file| file.path.clone()).collect();
    paths.sort();
    Plan::new(&repo.0, current, &paths, action)
        .unwrap()
        .prepare(tx)
        .unwrap()
}

fn assert_index(repo: &Repo, original: &[u8]) {
    assert_eq!(fs::read(repo.0.join(".git/index")).unwrap(), original);
    assert!(!repo.0.join(".git/index.lock").exists());
    assert_eq!(output(&repo.0, &["show", ":first.txt"]).unwrap(), "first");
    assert_eq!(output(&repo.0, &["show", ":second.txt"]).unwrap(), "second");
}

fn assert_prepared_index(repo: &Repo, tx: &IndexTransaction, action: Action) {
    let listed = tx
        .command(&repo.0)
        .args(["ls-files", "-z", "--", "first.txt", "second.txt"])
        .stdout(Stdio::piped())
        .output()
        .unwrap();
    assert!(listed.status.success());
    let expected: &[u8] = if action == Action::DeleteAndUnstageAdded {
        b""
    } else {
        b"first.txt\0second.txt\0"
    };
    assert_eq!(listed.stdout, expected);
}

#[test]
fn save_after_temporary_index_validation_rejects_the_batch_for_both_clients() {
    for action in [Action::DeleteAndUnstageAdded, Action::Delete] {
        let repo = pair();
        let index = fs::read(repo.0.join(".git/index")).unwrap();
        let path = repo.0.join("second.txt");
        let result = thread::scope(|scope| {
            let (ready, wait) = sync_channel(0);
            let (saved, resume) = sync_channel(0);
            let root = &repo;
            let delete = scope.spawn(move || {
                let tx = IndexTransaction::new(&root.0).unwrap();
                let current = changes::read(&root.0).unwrap();
                let batch = prepared(root, &tx, &current, action);
                assert_prepared_index(root, &tx, action);
                ready.send(()).unwrap();
                resume.recv().unwrap();
                batch.apply()
            });
            // Force a same-size save in the gap after git rm --cached. Restoring
            // the timestamp proves that metadata alone cannot close this race.
            wait.recv().unwrap();
            overwrite_preserving_mtime(&path, "edited\n");
            saved.send(()).unwrap();
            delete.join().unwrap()
        });
        assert!(matches!(result, Err(GitError::Changed)));
        assert_eq!(
            fs::read_to_string(repo.0.join("first.txt")).unwrap(),
            "first\n"
        );
        assert_eq!(fs::read_to_string(&path).unwrap(), "edited\n");
        assert_index(&repo, &index);
    }
}

#[test]
fn untracked_same_stat_save_after_confirmation_rejects_both_clients_before_capture() {
    let repo = pair();
    repo.write("local.txt", "before\n");
    let index = fs::read(repo.0.join(".git/index")).unwrap();
    let current = changes::read(&repo.0).unwrap();
    let selected = selection(&current);
    let mut paths: Vec<_> = selected.iter().map(|file| file.path.clone()).collect();
    paths.sort();
    let local = repo.0.join("local.txt");
    overwrite_preserving_mtime(&local, "edited\n");
    let refreshed = changes::read(&repo.0).unwrap();
    let local_version = |state: &Changes| {
        let file = state.files.iter().find(|f| f.path == "local.txt").unwrap();
        assert_eq!(file.status, "??");
        file.version.clone()
    };
    assert_ne!(local_version(&current), local_version(&refreshed));
    for action in [Action::Delete, Action::DeleteAndUnstageAdded] {
        // Exercise both sides of the last status request. The first content
        // fingerprint must never authorize bytes saved after confirmation.
        assert!(matches!(
            Plan::new(&repo.0, &current, &paths, action),
            Err(GitError::Changed)
        ));
        assert!(matches!(
            file_actions::execute(&repo.0, current.head.as_deref(), action, &selected),
            Err(GitError::Changed)
        ));
    }
    assert_eq!(fs::read_to_string(local).unwrap(), "edited\n");
    assert_eq!(
        fs::read_to_string(repo.0.join("first.txt")).unwrap(),
        "first\n"
    );
    assert_eq!(
        fs::read_to_string(repo.0.join("second.txt")).unwrap(),
        "second\n"
    );
    assert_index(&repo, &index);
}

#[test]
fn unchanged_subset_across_the_status_budget_deletes_in_either_selection_order() {
    let repo = Repo::new(true);
    for index in 0..100 {
        repo.write(&format!("local-{index:03}.txt"), "content\n");
    }
    let first = changes::read(&repo.0).unwrap();
    let second = changes::read(&repo.0).unwrap();
    assert_eq!(first.files.len(), 100);
    assert!(first
        .files
        .iter()
        .zip(&second.files)
        .all(|(a, b)| a.path == b.path && a.version == b.version));
    let mut selected = selection(&first);
    selected.retain(|file| matches!(file.path.as_str(), "local-000.txt" | "local-099.txt"));
    selected.reverse();
    assert_eq!(selected.len(), 2);
    file_actions::execute(&repo.0, first.head.as_deref(), Action::Delete, &selected).unwrap();
    assert!(!repo.0.join("local-000.txt").exists());
    assert!(!repo.0.join("local-099.txt").exists());
    assert_eq!(changes::read(&repo.0).unwrap().files.len(), 98);
}

#[test]
fn a_same_stat_edit_before_plan_capture_cannot_unstage_a_different_blob() {
    let repo = Repo::new(true);
    repo.git(&["config", "core.trustctime", "false"]);
    repo.git(&["config", "core.checkStat", "minimal"]);
    let save = |content: &str| {
        repo.write("second.txt", content);
        fs::File::options()
            .write(true)
            .open(repo.0.join("second.txt"))
            .unwrap()
            .set_modified(UNIX_EPOCH + Duration::from_secs(1_600_000_000))
            .unwrap();
    };
    repo.write("first.txt", "first\n");
    save("second\n");
    repo.git(&["add", "."]);
    let index = fs::read(repo.0.join(".git/index")).unwrap();
    let current = changes::read(&repo.0).unwrap();
    let selected = selection(&current);
    save("edited\n");
    let result = file_actions::execute(
        &repo.0,
        current.head.as_deref(),
        Action::DeleteAndUnstageAdded,
        &selected,
    );
    assert!(matches!(result, Err(GitError::Changed)));
    // A client can also refresh while Git still trusts the old cached stat.
    let tx = IndexTransaction::new(&repo.0).unwrap();
    assert!(matches!(
        super::index::unstage(&tx, &repo.0, &["second.txt".to_owned()]),
        Err(GitError::Changed)
    ));
    drop(tx);
    assert_eq!(
        fs::read_to_string(repo.0.join("second.txt")).unwrap(),
        "edited\n"
    );
    assert_index(&repo, &index);
}

#[test]
fn a_missing_second_file_restores_the_first_without_publishing() {
    let repo = pair();
    let index = fs::read(repo.0.join(".git/index")).unwrap();
    let tx = IndexTransaction::new(&repo.0).unwrap();
    let current = changes::read(&repo.0).unwrap();
    let batch = prepared(&repo, &tx, &current, Action::DeleteAndUnstageAdded);
    let storage = batch.storage.clone();
    fs::rename(repo.0.join("second.txt"), repo.0.join("moved.txt")).unwrap();
    assert!(matches!(batch.apply(), Err(GitError::Changed)));
    drop(tx);
    assert!(!storage.exists());
    assert_eq!(
        fs::read_to_string(repo.0.join("first.txt")).unwrap(),
        "first\n"
    );
    assert_eq!(
        fs::read_to_string(repo.0.join("moved.txt")).unwrap(),
        "second\n"
    );
    assert_index(&repo, &index);
}

#[test]
fn an_open_editor_saving_a_moved_file_keeps_the_new_bytes_and_both_staged_entries() {
    let repo = pair();
    let index = fs::read(repo.0.join(".git/index")).unwrap();
    let tx = IndexTransaction::new(&repo.0).unwrap();
    let current = changes::read(&repo.0).unwrap();
    let mut batch = prepared(&repo, &tx, &current, Action::DeleteAndUnstageAdded);
    let mut editor = fs::File::options()
        .write(true)
        .open(repo.0.join("first.txt"))
        .unwrap();
    batch.withdraw().unwrap();
    editor.write_all(b"later\n").unwrap();
    drop(editor);
    let result = batch.publish();
    assert!(matches!(batch.finish(result), Err(GitError::Changed)));
    drop(tx);
    assert_eq!(
        fs::read_to_string(repo.0.join("first.txt")).unwrap(),
        "later\n"
    );
    assert_eq!(
        fs::read_to_string(repo.0.join("second.txt")).unwrap(),
        "second\n"
    );
    assert_index(&repo, &index);
}

#[test]
fn save_after_batch_hashing_but_before_publication_restores_both_files_and_index() {
    let repo = pair();
    let alias = repo.0.join(".git/editor-copy");
    fs::hard_link(repo.0.join("first.txt"), &alias).unwrap();
    let index = fs::read(repo.0.join(".git/index")).unwrap();
    let tx = IndexTransaction::new(&repo.0).unwrap();
    let current = changes::read(&repo.0).unwrap();
    let mut batch = prepared(&repo, &tx, &current, Action::DeleteAndUnstageAdded);
    batch.withdraw().unwrap();
    for entry in &batch.plan.files {
        batch.check_contents(entry).unwrap();
    }
    assert_prepared_index(&repo, &tx, Action::DeleteAndUnstageAdded);
    // An alias remains writable after the selected name has been moved.
    overwrite_preserving_mtime(&alias, "later\n");
    let result = batch.publish_checked();
    assert!(matches!(batch.finish(result), Err(GitError::Changed)));
    drop(tx);
    assert_eq!(
        fs::read_to_string(repo.0.join("first.txt")).unwrap(),
        "later\n"
    );
    assert_eq!(
        fs::read_to_string(repo.0.join("second.txt")).unwrap(),
        "second\n"
    );
    assert_index(&repo, &index);
}

#[test]
fn a_recreated_name_wins_and_the_displaced_untracked_copy_is_recoverable() {
    let repo = pair();
    fs::create_dir(repo.0.join("nested")).unwrap();
    repo.write("nested/新增 [1].txt", "only local copy\n");
    let index = fs::read(repo.0.join(".git/index")).unwrap();
    let tx = IndexTransaction::new(&repo.0).unwrap();
    let current = changes::read(&repo.0).unwrap();
    let mut batch = prepared(&repo, &tx, &current, Action::DeleteAndUnstageAdded);
    let backup = batch.storage.join("nested/新增 [1].txt");
    batch.withdraw().unwrap();
    repo.write("nested/新增 [1].txt", "new arrival\n");
    let result = batch.publish();
    assert!(matches!(batch.finish(result), Err(GitError::UpdateRestore)));
    drop(tx);
    assert_eq!(fs::read_to_string(&backup).unwrap(), "only local copy\n");
    assert_eq!(
        fs::read_to_string(repo.0.join("nested/新增 [1].txt")).unwrap(),
        "new arrival\n"
    );
    assert_eq!(
        fs::read_to_string(repo.0.join("first.txt")).unwrap(),
        "first\n"
    );
    assert_eq!(
        fs::read_to_string(repo.0.join("second.txt")).unwrap(),
        "second\n"
    );
    assert_index(&repo, &index);
}

#[test]
fn cleanup_after_publication_never_touches_a_recreated_worktree_path() {
    let repo = pair();
    let tx = IndexTransaction::new(&repo.0).unwrap();
    let current = changes::read(&repo.0).unwrap();
    let mut batch = prepared(&repo, &tx, &current, Action::DeleteAndUnstageAdded);
    batch.withdraw().unwrap();
    batch.publish().unwrap();
    repo.write("second.txt", "new after publication\n");
    batch.finish(Ok(())).unwrap();
    drop(tx);
    assert_eq!(
        fs::read_to_string(repo.0.join("second.txt")).unwrap(),
        "new after publication\n"
    );
    assert!(
        output(&repo.0, &["ls-files", "--", "first.txt", "second.txt"])
            .unwrap()
            .is_empty()
    );
}

#[cfg(unix)]
#[test]
fn cleanup_preserves_a_late_save_through_an_open_descriptor() {
    let repo = pair();
    let tx = IndexTransaction::new(&repo.0).unwrap();
    let current = changes::read(&repo.0).unwrap();
    let mut batch = prepared(&repo, &tx, &current, Action::DeleteAndUnstageAdded);
    let mut writer = fs::File::options()
        .write(true)
        .open(repo.0.join("first.txt"))
        .unwrap();
    batch.withdraw().unwrap();
    batch.publish().unwrap();
    writer.write_all(b"later\n").unwrap();
    drop(writer);
    batch.finish(Ok(())).unwrap();
    assert_eq!(
        fs::read_to_string(repo.0.join("first.txt")).unwrap(),
        "later\n"
    );
}

#[test]
fn failed_index_publication_restores_all_files_including_untracked_edits() {
    let repo = pair();
    repo.write("one.txt", "unstaged only\n");
    repo.write("local.txt", "untracked only\n");
    let index = fs::read(repo.0.join(".git/index")).unwrap();
    let tx = IndexTransaction::new(&repo.0).unwrap();
    let current = changes::read(&repo.0).unwrap();
    let batch = prepared(&repo, &tx, &current, Action::DeleteAndUnstageAdded);
    let storage = batch.storage.clone();
    let command = tx.command(&repo.0);
    let temporary = command
        .get_envs()
        .find_map(|(key, value)| if key == "GIT_INDEX_FILE" { value } else { None })
        .unwrap();
    fs::remove_file(temporary).unwrap();
    assert!(matches!(batch.apply(), Err(GitError::Operation)));
    drop(tx);
    assert!(!storage.exists());
    for (path, text) in [
        ("one.txt", "unstaged only\n"),
        ("local.txt", "untracked only\n"),
        ("first.txt", "first\n"),
        ("second.txt", "second\n"),
    ] {
        assert_eq!(fs::read_to_string(repo.0.join(path)).unwrap(), text);
    }
    assert_index(&repo, &index);
}

#[test]
fn confirmed_delete_obeys_git_clean_filters_and_leaves_no_private_copies() {
    let repo = Repo::new(true);
    repo.write(".git/info/attributes", "*.txt text eol=crlf\n");
    fs::create_dir(repo.0.join("nested")).unwrap();
    repo.write("nested/新增 [1].txt", "line\r\n");
    repo.git(&["add", "nested"]);
    assert_eq!(
        output(&repo.0, &["show", ":nested/新增 [1].txt"]).unwrap(),
        "line"
    );
    let tx = IndexTransaction::new(&repo.0).unwrap();
    let current = changes::read(&repo.0).unwrap();
    let batch = prepared(&repo, &tx, &current, Action::DeleteAndUnstageAdded);
    let storage = batch.storage.clone();
    batch.apply().unwrap();
    drop(tx);
    assert!(!storage.exists());
    assert!(!repo.0.join("nested/新增 [1].txt").exists());
    assert!(output(&repo.0, &["ls-files", "--", "nested"])
        .unwrap()
        .is_empty());
}

#[cfg(unix)]
#[test]
fn symlink_deletion_never_hashes_or_deletes_its_target() {
    let repo = Repo::new(true);
    std::os::unix::fs::symlink("one.txt", repo.0.join("link")).unwrap();
    repo.git(&["add", "link"]);
    let tx = IndexTransaction::new(&repo.0).unwrap();
    let current = changes::read(&repo.0).unwrap();
    prepared(&repo, &tx, &current, Action::DeleteAndUnstageAdded)
        .apply()
        .unwrap();
    assert_eq!(fs::read_to_string(repo.0.join("one.txt")).unwrap(), "one\n");
    assert!(repo.0.join("link").symlink_metadata().is_err());
}
