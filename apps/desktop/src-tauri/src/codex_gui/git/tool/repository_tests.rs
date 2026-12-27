use super::super::{output, repository};
use super::action_tests::{action, remote_pair};
use super::{changes, commit, file_actions, repositories, tests::Repo, GitError, SelectedFile};
use crate::codex_gui::platform::execution_path;
use std::{fs, path::Path};

fn add_child(parent: &Repo, source: &Repo, path: &str) {
    parent.git(&[
        "-c",
        "protocol.file.allow=always",
        "submodule",
        "add",
        &execution_path(&source.0),
        path,
    ]);
    parent.git(&["commit", "-am", "add child"]);
    let child = Repo(parent.0.join(path));
    child.git(&["config", "user.name", "Test"]);
    child.git(&["config", "user.email", "test@example.invalid"]);
    child.git(&["config", "commit.gpgsign", "false"]);
    // The parent owns the checkout's lifetime.
    std::mem::forget(child);
}

fn child_updated_before_parent(path: &str) -> (Repo, Repo, Repo) {
    let source = Repo::new(true);
    let (remote, local) = remote_pair();
    add_child(&remote, &source, path);
    remote.git(&["branch", "-f", "published", "HEAD"]);
    action(&local, "update", None, "merge").unwrap();
    local.git(&[
        "-c",
        "protocol.file.allow=always",
        "submodule",
        "update",
        "--init",
    ]);

    source.write("one.txt", "new revision\n");
    source.git(&["commit", "-am", "advance child"]);
    for repo in [&remote, &local] {
        repo.git(&["-C", path, "fetch", "origin"]);
        repo.git(&["-C", path, "merge", "--ff-only", "origin/main"]);
    }
    remote.git(&["commit", "-am", "pin updated child"]);
    remote.git(&["branch", "-f", "published", "HEAD"]);
    (source, remote, local)
}

#[test]
fn child_first_update_accepts_only_the_exact_upstream_gitlink() {
    let path = "packages/子 项目 [1]";
    for (operation, strategy) in [("update", "merge"), ("pull", "rebase")] {
        let (source, remote, local) = child_updated_before_parent(path);
        let child = local.0.join(path);
        let child_head = changes::head(&source.0);
        assert_eq!(changes::head(&child), child_head);
        assert_eq!(
            changes::read(&local.0).unwrap().files[0].reference_changed,
            Some(true)
        );
        action(&local, operation, None, strategy).unwrap();
        assert_eq!(changes::head(&local.0), changes::head(&remote.0));
        assert_eq!(changes::head(&child), child_head);
        assert!(changes::read(&local.0).unwrap().files.is_empty());
        assert!(output(&local.0, &["stash", "list"]).unwrap().is_empty());
        assert!(super::update_backup::read(&local.0).unwrap().is_none());
    }
}

fn assert_update_blocked(local: &Repo, path: &str) {
    let parent = changes::head(&local.0);
    let child = changes::head(&local.0.join(path));
    let index = output(&local.0, &["ls-files", "--stage"]).unwrap();
    assert!(matches!(
        action(local, "update", None, "merge"),
        Err(GitError::UpdateSubmodule)
    ));
    assert_eq!(changes::head(&local.0), parent);
    assert_eq!(changes::head(&local.0.join(path)), child);
    assert_eq!(output(&local.0, &["ls-files", "--stage"]).unwrap(), index);
    assert!(output(&local.0, &["stash", "list"]).unwrap().is_empty());
    assert!(super::update_backup::read(&local.0).unwrap().is_none());
}

#[test]
fn child_first_update_preserves_local_edits_and_staged_references() {
    let (_source, _remote, local) = child_updated_before_parent("child");
    local.git(&["config", "submodule.child.ignore", "all"]);
    local.write("child/one.txt", "unsaved child work\n");
    assert_update_blocked(&local, "child");
    assert_eq!(
        fs::read_to_string(local.0.join("child/one.txt")).unwrap(),
        "unsaved child work\n"
    );
    local.write("child/one.txt", "new revision\n");
    local.write("local.txt", "unsaved parent work\n");
    assert_update_blocked(&local, "child");
    assert_eq!(
        fs::read_to_string(local.0.join("local.txt")).unwrap(),
        "unsaved parent work\n"
    );
    fs::remove_file(local.0.join("local.txt")).unwrap();
    local.git(&["add", "-f", "child"]);
    assert_update_blocked(&local, "child");
}

#[test]
fn child_first_update_rejects_unmatched_revisions_and_divergent_parents() {
    let (source, _remote, local) = child_updated_before_parent("child");
    let matching = changes::head(&source.0).unwrap();
    source.write("one.txt", "different child\n");
    source.git(&["commit", "-am", "child ahead of published parent"]);
    local.git(&["-C", "child", "fetch", "origin"]);
    local.git(&["-C", "child", "merge", "--ff-only", "origin/main"]);
    assert_update_blocked(&local, "child");

    local.git(&["-C", "child", "switch", "--detach", &matching]);
    local.write("one.txt", "parent diverges\n");
    local.git(&["commit", "-m", "local parent change", "--", "one.txt"]);
    assert_update_blocked(&local, "child");
}

fn selection(root: &Path, path: &str) -> (Option<String>, Vec<SelectedFile>) {
    let current = changes::read(root).unwrap();
    let file = current.files.iter().find(|file| file.path == path).unwrap();
    (
        current.head,
        vec![SelectedFile {
            path: file.path.clone(),
            version: file.version.clone(),
        }],
    )
}

fn staged_gitlink() -> (Repo, Repo, String, String) {
    let source = Repo::new(true);
    let parent = Repo::new(true);
    add_child(&parent, &source, "child");
    parent.git(&["config", "diff.submodule", "short"]);
    parent.write("child/one.txt", "staged revision\n");
    parent.git(&["-C", "child", "commit", "-am", "selected"]);
    parent.git(&["add", "--", "child"]);
    let index = output(&parent.0, &["rev-parse", ":child"]).unwrap();
    parent.write("child/one.txt", "later revision\n");
    parent.git(&["-C", "child", "commit", "-am", "later"]);
    let checkout = changes::head(&parent.0.join("child")).unwrap();
    assert_ne!(index, checkout);
    (source, parent, index, checkout)
}

fn gitlink_request(
    repo: &Repo,
    action: &str,
    selected: &SelectedFile,
    selection: serde_json::Value,
) -> super::Result<serde_json::Value> {
    let mut input = serde_json::json!({
        "action":action, "head":changes::head(&repo.0), "selection":selection,
        "files":[{"path":selected.path, "version":selected.version}],
    });
    if action == "commit" {
        input["message"] = "record child".into();
        input["branch"] = "main".into();
    }
    let request = serde_json::from_value(input).unwrap();
    super::staging::execute(&repo.0, request)
        .map(|response| serde_json::to_value(response).unwrap())
}

#[test]
fn explicitly_staged_gitlink_is_preserved_in_preview_ai_and_commit() {
    let (_source, parent, index, checkout) = staged_gitlink();
    let current = changes::read(&parent.0).unwrap();
    let file = current
        .files
        .iter()
        .find(|file| file.path == "child")
        .unwrap();
    assert_eq!(file.status, "MM");
    assert_eq!(file.index_gitlink.as_ref(), Some(&index));
    assert_eq!(file.worktree_gitlink.as_ref(), Some(&checkout));
    let (head, selected) = selection(&parent.0, "child");
    let empty = serde_json::json!({});
    let preview = gitlink_request(&parent, "preview", &selected[0], empty.clone()).unwrap();
    let text = preview["text"].as_str().unwrap();
    assert!(text.contains(&index) && !text.contains(&checkout));
    let context = super::message_context::scoped(
        &parent.0,
        head.as_deref(),
        &selected,
        &super::staging::Selection::default(),
    )
    .unwrap();
    assert!(context.contains(&index) && !context.contains(&checkout));
    gitlink_request(&parent, "commit", &selected[0], empty).unwrap();
    assert_eq!(
        output(&parent.0, &["rev-parse", "HEAD:child"]).unwrap(),
        index
    );
    assert_eq!(output(&parent.0, &["rev-parse", ":child"]).unwrap(), index);
    assert_eq!(changes::head(&parent.0.join("child")).unwrap(), checkout);
}

#[test]
fn staged_gitlink_remains_visible_after_checkout_returns_to_parent_revision() {
    let (_source, parent, index, _) = staged_gitlink();
    let recorded = output(&parent.0, &["rev-parse", "HEAD:child"]).unwrap();
    parent.git(&["-C", "child", "switch", "--detach", &recorded]);
    let status = changes::read(&parent.0).unwrap();
    assert_eq!(status.files[0].reference_changed, Some(true));
    let (head, files) = selection(&parent.0, "child");
    // A legacy commit request has no Selection payload. It must still respect the staged pointer.
    commit::create(&parent.0, head.as_deref(), "selected link", &files).unwrap();
    assert_eq!(
        output(&parent.0, &["rev-parse", "HEAD:child"]).unwrap(),
        index
    );
    assert_eq!(changes::head(&parent.0.join("child")).unwrap(), recorded);
}

#[test]
fn automatic_reference_updates_are_pinned_to_both_index_and_child_revision() {
    let (_source, parent, index, checkout) = staged_gitlink();
    let (head, files) = selection(&parent.0, "child");
    let generated = |original: &str, next: &str| {
        serde_json::json!({
            "generatedGitlinks":[{"path":"child","index":original,"head":next}]
        })
    };
    for invalid in [generated(&checkout, &checkout), generated(&index, &index)] {
        assert!(matches!(
            gitlink_request(&parent, "commit", &files[0], invalid),
            Err(GitError::Changed)
        ));
        assert_eq!(changes::head(&parent.0), head);
        assert_eq!(output(&parent.0, &["rev-parse", ":child"]).unwrap(), index);
    }
    gitlink_request(&parent, "commit", &files[0], generated(&index, &checkout)).unwrap();
    assert_eq!(
        output(&parent.0, &["rev-parse", "HEAD:child"]).unwrap(),
        checkout
    );
    assert_eq!(
        output(&parent.0, &["rev-parse", ":child"]).unwrap(),
        checkout
    );
}

#[test]
fn discovers_recursive_submodules_and_missing_checkouts_from_worktrees() {
    let grandchild = Repo::new(true);
    let source = Repo::new(true);
    add_child(&source, &grandchild, "nested child");
    let parent = Repo::new(true);
    add_child(&parent, &source, "packages/子 项目");
    let entries = repositories::read(&parent.0).unwrap();
    assert_eq!(
        entries
            .iter()
            .map(|entry| (entry.path.as_str(), entry.available))
            .collect::<Vec<_>>(),
        vec![
            ("", true),
            ("packages/子 项目", true),
            ("packages/子 项目/nested child", false)
        ]
    );
    parent.git(&[
        "-c",
        "protocol.file.allow=always",
        "submodule",
        "update",
        "--init",
        "--recursive",
    ]);
    assert!(repositories::read(&parent.0)
        .unwrap()
        .iter()
        .all(|entry| entry.available));
    let tree = parent.0.join("linked-tree");
    parent.git(&["worktree", "add", "-b", "linked", &execution_path(&tree)]);
    let entries = repositories::read(&tree).unwrap();
    assert_eq!(entries.len(), 2);
    assert!(!entries[1].available);
    assert!(matches!(
        repository(&tree.join("packages/子 项目")),
        Err(GitError::Repository)
    ));
}

#[test]
fn child_commits_and_parent_reference_commits_remain_separate_and_detect_stale_heads() {
    let source = Repo::new(true);
    let parent = Repo::new(true);
    add_child(&parent, &source, "child");
    let child = parent.0.join("child");
    let original_parent = changes::head(&parent.0);
    fs::write(child.join("one.txt"), "child edit\n").unwrap();
    assert_eq!(
        changes::read(&parent.0).unwrap().files[0].reference_changed,
        Some(false)
    );
    let (head, files) = selection(&child, "one.txt");
    commit::create(&child, head.as_deref(), "child commit", &files).unwrap();
    assert_eq!(changes::head(&parent.0), original_parent);
    assert!(changes::read(&parent.0)
        .unwrap()
        .files
        .iter()
        .any(|file| file.path == "child" && file.submodule));
    assert_eq!(
        changes::read(&parent.0).unwrap().files[0].reference_changed,
        Some(true)
    );
    let (parent_head, stale) = selection(&parent.0, "child");
    fs::write(child.join("one.txt"), "another child edit\n").unwrap();
    let (head, files) = selection(&child, "one.txt");
    let child_head =
        commit::create(&child, head.as_deref(), "another child commit", &files).unwrap();
    assert!(matches!(
        commit::create(&parent.0, parent_head.as_deref(), "stale", &stale),
        Err(GitError::Changed)
    ));
    let (head, files) = selection(&parent.0, "child");
    commit::create(&parent.0, head.as_deref(), "update child reference", &files).unwrap();
    assert_eq!(
        output(&parent.0, &["rev-parse", "HEAD:child"]).unwrap(),
        child_head
    );
    assert!(changes::read(&parent.0).unwrap().files.is_empty());
}

#[test]
fn submodule_changes_are_visible_and_directory_actions_do_not_touch_children() {
    let source = Repo::new(true);
    let parent = Repo::new(true);
    add_child(&parent, &source, "child");
    parent.git(&["config", "submodule.child.ignore", "all"]);
    fs::write(parent.0.join("child/one.txt"), "keep child work\n").unwrap();
    let (head, files) = selection(&parent.0, "child");
    for action in [file_actions::Action::Rollback, file_actions::Action::Delete] {
        assert!(file_actions::execute(&parent.0, head.as_deref(), action, &files).is_err());
    }
    assert_eq!(
        fs::read_to_string(parent.0.join("child/one.txt")).unwrap(),
        "keep child work\n"
    );
    parent.git(&["config", "submodule.recurse", "true"]);
    let request = serde_json::from_value(serde_json::json!({
        "operation": "revision", "action": "reset", "cwd": execution_path(&parent.0),
        "head": head, "commit": head, "branch": "main", "mode": "hard",
        "files": files.iter().map(|file| serde_json::json!({ "path": file.path, "version": file.version }))
            .collect::<Vec<_>>()
    })).unwrap();
    super::execute(request).unwrap();
    assert_eq!(
        fs::read_to_string(parent.0.join("child/one.txt")).unwrap(),
        "keep child work\n"
    );
    parent.git(&["submodule", "deinit", "--force", "child"]);
    assert!(!repositories::read(&parent.0).unwrap()[1].available);
    assert!(matches!(
        repository(&parent.0.join("child")),
        Err(GitError::Repository)
    ));
    fs::create_dir(parent.0.join("ordinary-folder")).unwrap();
    assert_eq!(
        repository(&parent.0.join("ordinary-folder")).unwrap(),
        parent.0
    );
}

#[test]
fn discovery_is_opt_in_for_existing_clients() {
    let parent = Repo::new(true);
    let old = serde_json::json!({ "operation": "repository", "cwd": parent.0.to_str().unwrap() });
    let response = super::execute(serde_json::from_value(old.clone()).unwrap()).unwrap();
    assert!(serde_json::to_value(response)
        .unwrap()
        .get("repositories")
        .is_none());
    let mut new = old;
    new["includeChildren"] = true.into();
    let response = super::execute(serde_json::from_value(new).unwrap()).unwrap();
    assert_eq!(
        serde_json::to_value(response).unwrap()["repositories"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
}
