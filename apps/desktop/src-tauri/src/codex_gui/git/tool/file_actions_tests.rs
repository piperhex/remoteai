use super::super::output;
use super::{
    changes,
    file_actions::{self, Action},
    tests::Repo,
    GitError, SelectedFile,
};
use std::fs;

fn selection(repo: &Repo, paths: &[&str]) -> (Option<String>, Vec<SelectedFile>) {
    let state = changes::read(&repo.0).unwrap();
    let selected = paths
        .iter()
        .map(|path| {
            let file = state.files.iter().find(|file| file.path == *path).unwrap();
            SelectedFile {
                path: file.path.clone(),
                version: file.version.clone(),
            }
        })
        .collect();
    (state.head, selected)
}

fn apply(repo: &Repo, action: Action, paths: &[&str]) {
    let (head, files) = selection(repo, paths);
    file_actions::execute(&repo.0, head.as_deref(), action, &files).unwrap();
}

#[test]
fn rollback_restores_selected_staged_and_unstaged_content_only() {
    let repo = Repo::new(true);
    repo.write("one.txt", "selected staged\n");
    repo.write("two.txt", "unrelated staged\n");
    repo.git(&["add", "."]);
    repo.write("one.txt", "selected unstaged\n");
    repo.write("two.txt", "unrelated unstaged\n");
    apply(&repo, Action::Rollback, &["one.txt"]);
    assert_eq!(fs::read_to_string(repo.0.join("one.txt")).unwrap(), "one\n");
    assert_eq!(output(&repo.0, &["show", ":one.txt"]).unwrap(), "one");
    assert_eq!(
        output(&repo.0, &["show", ":two.txt"]).unwrap(),
        "unrelated staged"
    );
    assert_eq!(
        fs::read_to_string(repo.0.join("two.txt")).unwrap(),
        "unrelated unstaged\n"
    );
    assert_eq!(changes::read(&repo.0).unwrap().files.len(), 1);
}

#[test]
fn rollback_removes_only_selected_new_files_with_literal_names_and_without_head() {
    for initial in [true, false] {
        let repo = Repo::new(initial);
        repo.write("新增 [1].txt", "new\n");
        repo.write("新增 1.txt", "keep\n");
        repo.write("staged.txt", "staged\n");
        repo.git(&["add", "staged.txt"]);
        apply(&repo, Action::Rollback, &["新增 [1].txt", "staged.txt"]);
        assert!(!repo.0.join("新增 [1].txt").exists());
        assert!(!repo.0.join("staged.txt").exists());
        assert!(repo.0.join("新增 1.txt").exists());
        let state = changes::read(&repo.0).unwrap();
        assert_eq!(state.files.len(), 1);
        assert_eq!(state.files[0].path, "新增 1.txt");
    }
}

#[test]
fn rollback_restores_deleted_files_and_rename_sources() {
    let repo = Repo::new(true);
    repo.git(&["mv", "one.txt", "renamed [1].txt"]);
    repo.git(&["rm", "two.txt"]);
    apply(&repo, Action::Rollback, &["renamed [1].txt", "two.txt"]);
    assert!(!repo.0.join("renamed [1].txt").exists());
    assert_eq!(fs::read_to_string(repo.0.join("one.txt")).unwrap(), "one\n");
    assert_eq!(fs::read_to_string(repo.0.join("two.txt")).unwrap(), "two\n");
    assert!(changes::read(&repo.0).unwrap().files.is_empty());
}

#[test]
fn delete_removes_the_file_without_committing_or_touching_staging() {
    let repo = Repo::new(true);
    repo.write("one.txt", "staged\n");
    repo.git(&["add", "one.txt"]);
    repo.write("two.txt", "keep\n");
    repo.write("new.txt", "new\n");
    repo.write("legacy.txt", "only staged copy\n");
    repo.git(&["add", "legacy.txt"]);
    let head = changes::head(&repo.0);
    let staged = output(&repo.0, &["diff", "--cached"]).unwrap();
    apply(&repo, Action::Delete, &["one.txt", "new.txt", "legacy.txt"]);
    assert!(!repo.0.join("one.txt").exists());
    assert!(!repo.0.join("new.txt").exists());
    assert!(!repo.0.join("legacy.txt").exists());
    assert_eq!(
        fs::read_to_string(repo.0.join("two.txt")).unwrap(),
        "keep\n"
    );
    assert_eq!(changes::head(&repo.0), head);
    assert_eq!(output(&repo.0, &["diff", "--cached"]).unwrap(), staged);
}

#[test]
fn confirmed_delete_unstages_only_unchanged_additions_in_the_selection() {
    for initial in [true, false] {
        let repo = Repo::new(initial);
        repo.write("新增 [1].txt", "identical\n");
        repo.write("新增 1.txt", "unselected\n");
        repo.write("edited.txt", "staged\n");
        repo.git(&["add", "."]);
        repo.write("edited.txt", "edited after staging\n");
        repo.write("untracked.txt", "local only\n");
        let state = changes::read(&repo.0).unwrap();
        let files = serde_json::to_value(&state.files).unwrap();
        for file in files.as_array().unwrap() {
            assert_eq!(
                file.get("unstageOnDelete").is_some(),
                file["status"] == "A "
            );
        }
        apply(
            &repo,
            Action::DeleteAndUnstageAdded,
            &["新增 [1].txt", "edited.txt", "untracked.txt"],
        );
        for path in ["新增 [1].txt", "edited.txt", "untracked.txt"] {
            assert!(!repo.0.join(path).exists());
        }
        assert!(repo.0.join("新增 1.txt").exists());
        assert_eq!(output(&repo.0, &["show", ":edited.txt"]).unwrap(), "staged");
        let next = changes::read(&repo.0).unwrap();
        assert_eq!(next.head, state.head);
        let statuses = next
            .files
            .iter()
            .map(|file| (file.path.as_str(), file.status.as_str()))
            .collect::<std::collections::BTreeMap<_, _>>();
        assert_eq!(statuses.len(), 2);
        assert_eq!(statuses["新增 1.txt"], "A ");
        assert_eq!(statuses["edited.txt"], "AD");
    }
}

#[test]
fn mixed_delete_keeps_staged_edits_renames_and_unchecked_entries() {
    let repo = Repo::new(true);
    repo.write("one.txt", "staged modification\n");
    repo.git(&["mv", "two.txt", "moved.txt"]);
    repo.write("added.txt", "added\n");
    repo.write("hidden.txt", "saved\n");
    repo.git(&["add", "."]);
    repo.git(&["update-index", "--assume-unchanged", "hidden.txt"]);
    repo.write("hidden.txt", "different on disk\n");
    let state = changes::read(&repo.0).unwrap();
    let eligible = state
        .files
        .iter()
        .filter(|file| file.unstage_on_delete)
        .map(|file| file.path.as_str())
        .collect::<Vec<_>>();
    assert_eq!(eligible, ["added.txt"]);
    let action = serde_json::from_str::<Action>(r#""deleteAndUnstageAdded""#).unwrap();
    apply(
        &repo,
        action,
        &["added.txt", "one.txt", "moved.txt", "hidden.txt"],
    );
    assert_eq!(
        output(&repo.0, &["show", ":one.txt"]).unwrap(),
        "staged modification"
    );
    assert_eq!(output(&repo.0, &["show", ":moved.txt"]).unwrap(), "two");
    assert_eq!(output(&repo.0, &["show", ":hidden.txt"]).unwrap(), "saved");
    assert!(output(&repo.0, &["ls-files", "--", "added.txt"])
        .unwrap()
        .is_empty());
}

#[test]
fn staged_addition_edited_during_confirmation_rejects_the_whole_delete() {
    let repo = Repo::new(true);
    repo.write("first.txt", "first\n");
    repo.write("second.txt", "second\n");
    repo.git(&["add", "."]);
    let (head, files) = selection(&repo, &["first.txt", "second.txt"]);
    let index = fs::read(repo.0.join(".git/index")).unwrap();
    repo.write("second.txt", "later edit\n");
    let result = file_actions::execute(
        &repo.0,
        head.as_deref(),
        Action::DeleteAndUnstageAdded,
        &files,
    );
    assert!(matches!(result, Err(GitError::Changed)));
    assert!(repo.0.join("first.txt").exists());
    assert_eq!(
        fs::read_to_string(repo.0.join("second.txt")).unwrap(),
        "later edit\n"
    );
    assert_eq!(fs::read(repo.0.join(".git/index")).unwrap(), index);
    assert!(!repo.0.join(".git/index.lock").exists());
}

#[test]
fn previously_deleted_or_missing_additions_never_consume_another_selected_file() {
    for skip_worktree in [false, true] {
        let repo = Repo::new(true);
        repo.write("first.txt", "keep this file\n");
        repo.write("missing.txt", "only staged copy\n");
        repo.git(&["add", "."]);
        if skip_worktree {
            repo.git(&["update-index", "--skip-worktree", "missing.txt"]);
        }
        fs::remove_file(repo.0.join("missing.txt")).unwrap();
        let state = changes::read(&repo.0).unwrap();
        let missing = state
            .files
            .iter()
            .find(|f| f.path == "missing.txt")
            .unwrap();
        assert!(!missing.unstage_on_delete);
        let (head, files) = selection(&repo, &["first.txt", "missing.txt"]);
        let index = fs::read(repo.0.join(".git/index")).unwrap();
        let result = file_actions::execute(
            &repo.0,
            head.as_deref(),
            Action::DeleteAndUnstageAdded,
            &files,
        );
        assert!(matches!(result, Err(GitError::Changed)));
        assert!(repo.0.join("first.txt").exists());
        assert!(!repo.0.join("missing.txt").exists());
        assert_eq!(fs::read(repo.0.join(".git/index")).unwrap(), index);
        assert_eq!(
            output(&repo.0, &["show", ":missing.txt"]).unwrap(),
            "only staged copy"
        );
    }
}

#[test]
fn stale_selection_and_head_reject_the_entire_batch_before_mutation() {
    let repo = Repo::new(true);
    repo.write("one.txt", "first\n");
    repo.write("two.txt", "second\n");
    let (head, files) = selection(&repo, &["one.txt", "two.txt"]);
    repo.write("two.txt", "changed during confirmation\n");
    for action in [Action::Rollback, Action::Delete] {
        assert!(matches!(
            file_actions::execute(&repo.0, head.as_deref(), action, &files),
            Err(GitError::Changed)
        ));
        assert_eq!(
            fs::read_to_string(repo.0.join("one.txt")).unwrap(),
            "first\n"
        );
        assert!(!repo.0.join(".git/index.lock").exists());
    }
    let (_, files) = selection(&repo, &["one.txt"]);
    assert!(matches!(
        file_actions::execute(&repo.0, None, Action::Rollback, &files),
        Err(GitError::Changed)
    ));
}

#[test]
fn rejects_unselected_recreated_rename_sources_and_external_paths() {
    let repo = Repo::new(true);
    repo.git(&["mv", "one.txt", "renamed.txt"]);
    repo.write("one.txt", "keep new content\n");
    let (head, files) = selection(&repo, &["renamed.txt"]);
    assert!(matches!(
        file_actions::execute(&repo.0, head.as_deref(), Action::Rollback, &files),
        Err(GitError::Changed)
    ));
    assert_eq!(
        fs::read_to_string(repo.0.join("one.txt")).unwrap(),
        "keep new content\n"
    );
    let files = [SelectedFile {
        path: "../outside.txt".into(),
        version: "fake".into(),
    }];
    assert!(file_actions::execute(&repo.0, head.as_deref(), Action::Delete, &files).is_err());
}

#[test]
fn rollback_never_expands_a_deleted_path_over_an_unselected_index_entry() {
    let repo = Repo::new(true);
    repo.git(&["rm", "one.txt"]);
    fs::create_dir(repo.0.join("one.txt")).unwrap();
    repo.write("one.txt/child", "staged only\n");
    repo.git(&["add", "one.txt/child"]);
    fs::remove_file(repo.0.join("one.txt/child")).unwrap();
    fs::remove_dir(repo.0.join("one.txt")).unwrap();
    let (head, selected) = selection(&repo, &["one.txt"]);
    let before = output(&repo.0, &["ls-files", "--stage"]).unwrap();
    assert!(matches!(
        file_actions::execute(&repo.0, head.as_deref(), Action::Rollback, &selected),
        Err(GitError::Changed)
    ));
    assert!(matches!(
        super::commit::selected_paths(&changes::read(&repo.0).unwrap(), &selected),
        Err(GitError::Changed)
    ));
    assert_eq!(output(&repo.0, &["ls-files", "--stage"]).unwrap(), before);
    assert!(!repo.0.join("one.txt").exists());
}

#[test]
fn rejects_busy_index_and_unfinished_merge() {
    let repo = Repo::new(true);
    repo.write("one.txt", "keep\n");
    let (head, files) = selection(&repo, &["one.txt"]);
    repo.write(".git/index.lock", "owned elsewhere");
    assert!(matches!(
        file_actions::execute(&repo.0, head.as_deref(), Action::Delete, &files),
        Err(GitError::Locked)
    ));
    assert_eq!(
        fs::read_to_string(repo.0.join(".git/index.lock")).unwrap(),
        "owned elsewhere"
    );
    fs::remove_file(repo.0.join(".git/index.lock")).unwrap();
    repo.write(".git/MERGE_HEAD", head.as_deref().unwrap());
    assert!(matches!(
        file_actions::execute(&repo.0, head.as_deref(), Action::Rollback, &files),
        Err(GitError::Conflict)
    ));
    assert_eq!(
        fs::read_to_string(repo.0.join("one.txt")).unwrap(),
        "keep\n"
    );
}

#[test]
fn refuses_directory_replacements_before_removing_other_files() {
    let repo = Repo::new(true);
    fs::remove_file(repo.0.join("one.txt")).unwrap();
    fs::create_dir(repo.0.join("one.txt")).unwrap();
    repo.write("one.txt/keep.txt", "keep\n");
    repo.write("new.txt", "keep new\n");
    let (head, files) = selection(&repo, &["new.txt", "one.txt"]);
    assert!(matches!(
        file_actions::execute(&repo.0, head.as_deref(), Action::Rollback, &files),
        Err(GitError::File)
    ));
    assert!(repo.0.join("new.txt").exists());
    assert!(repo.0.join("one.txt/keep.txt").exists());
}
