use super::*;
use std::fs;

struct Repo(PathBuf);
impl Repo {
    fn git(&self, args: &[&str]) -> String {
        output(&self.0, args).unwrap_or_else(|error| panic!("{args:?}: {error}"))
    }

    fn remote(&self, remote: &Repo) {
        self.git(&["remote", "add", "origin", &execution_path(&remote.0)]);
    }

    fn checkout_remote(&self, reference: &str, local: &str) -> Result<GitStatus> {
        let request = serde_json::from_value(serde_json::json!({
            "operation": "switchRemote", "cwd": execution_path(&self.0),
            "reference": reference, "localBranch": local,
        }))
        .unwrap();
        execute(request, &self.0)
    }

    fn new() -> Self {
        let root = std::env::temp_dir().join(format!("csw-git-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&root).unwrap();
        assert!(run(&root, &["init", "-b", "main"])
            .unwrap()
            .status
            .success());
        assert!(run(&root, &["config", "user.name", "Test"])
            .unwrap()
            .status
            .success());
        assert!(
            run(&root, &["config", "user.email", "test@example.invalid"])
                .unwrap()
                .status
                .success()
        );
        fs::write(root.join("file.txt"), "base\n").unwrap();
        assert!(run(&root, &["config", "core.autocrlf", "false"])
            .unwrap()
            .status
            .success());
        assert!(run(&root, &["add", "."]).unwrap().status.success());
        assert!(run(&root, &["commit", "-m", "initial"])
            .unwrap()
            .status
            .success());
        Self(root.canonicalize().unwrap())
    }
}
impl Drop for Repo {
    fn drop(&mut self) {
        // Git's read-only object files require writable attributes before cleanup on Windows.
        if fs::remove_dir_all(&self.0).is_err() {
            eprintln!("Test repository cleanup deferred");
        }
    }
}

#[test]
fn lists_switches_and_creates_branches_without_losing_dirty_files() {
    let repo = Repo::new();
    fs::write(repo.0.join("untracked.txt"), "keep").unwrap();
    switch(&repo.0, "feature/test", true).unwrap();
    let state = status(&repo.0).unwrap();
    assert_eq!(state.branch.as_deref(), Some("feature/test"));
    assert_eq!(state.changed_files, 1);
    assert_eq!(state.branches.len(), 2);
    switch(&repo.0, "main", false).unwrap();
    assert_eq!(
        fs::read_to_string(repo.0.join("untracked.txt")).unwrap(),
        "keep"
    );
}

#[test]
fn refuses_checkout_that_would_overwrite_local_changes() {
    let repo = Repo::new();
    switch(&repo.0, "feature", true).unwrap();
    fs::write(repo.0.join("file.txt"), "branch\n").unwrap();
    run(&repo.0, &["commit", "-am", "change"]).unwrap();
    switch(&repo.0, "main", false).unwrap();
    fs::write(repo.0.join("file.txt"), "local\n").unwrap();
    assert!(matches!(
        switch(&repo.0, "feature", false),
        Err(GitError::Checkout)
    ));
    assert_eq!(
        fs::read_to_string(repo.0.join("file.txt")).unwrap(),
        "local\n"
    );
}

#[test]
fn creates_independent_worktree_and_marks_occupied_branches() {
    let repo = Repo::new();
    let storage = repo.0.join("trees");
    fs::write(repo.0.join("file.txt"), "local\n").unwrap();
    let target = create_worktree(&repo.0, &storage, "parallel").unwrap();
    assert_eq!(
        fs::read_to_string(target.join("file.txt")).unwrap(),
        "base\n"
    );
    assert_eq!(status(&repo.0).unwrap().branch.as_deref(), Some("main"));
    assert!(status(&target).unwrap().is_worktree);
    assert!(status(&repo.0)
        .unwrap()
        .branches
        .iter()
        .any(|branch| branch.name == "parallel" && branch.occupied));
    assert!(switch(&repo.0, "parallel", false).is_err());
    assert!(create_worktree(&repo.0, &storage, "parallel").is_err());
}

#[test]
fn validates_names_and_counts_renames_once() {
    let repo = Repo::new();
    for branch in ["-f", "../bad", "@{-1}", "bad\nname", "HEAD"] {
        assert!(validate_branch(&repo.0, branch).is_err(), "{branch}");
    }
    assert_eq!(count_changes(b"R  new\0old\0?? another\0 M file\0"), 3);
}

#[tokio::test]
async fn a_running_task_protects_its_branch_but_not_a_linked_worktree() {
    use crate::codex_gui::workspace_activity::{WorkspaceActivity, WorkspaceKey, WorkspaceRequest};
    let repo = Repo::new();
    let linked = create_worktree(&repo.0, &repo.0.join("trees"), "parallel").unwrap();
    fs::create_dir(repo.0.join("src")).unwrap();
    let activity = WorkspaceActivity::default();
    let key = WorkspaceKey::resolve(repo.0.join("src").to_str().unwrap()).unwrap();
    activity
        .begin(
            "host",
            WorkspaceRequest {
                id: 1,
                method: "turn/start",
                params: &serde_json::json!({"threadId": "chat"}),
            },
            Some(key),
        )
        .await
        .unwrap();
    activity
        .response(
            "host",
            1,
            Some(&serde_json::json!({"turn": {"id": "turn", "status": "inProgress"}})),
        )
        .await;
    assert!(activity
        .change(WorkspaceKey::resolve(repo.0.to_str().unwrap()).unwrap())
        .await
        .is_err());
    let guard = activity
        .change(WorkspaceKey::resolve(linked.to_str().unwrap()).unwrap())
        .await
        .unwrap();
    switch(&linked, "another", true).unwrap();
    assert_eq!(status(&repo.0).unwrap().branch.as_deref(), Some("main"));
    drop(guard);
    activity
        .event(
            "host",
            "turn/completed",
            &serde_json::json!({"threadId": "chat", "turn": {"id": "turn", "status": "completed"}}),
        )
        .await;
    let _guard = activity
        .change(WorkspaceKey::resolve(repo.0.to_str().unwrap()).unwrap())
        .await
        .unwrap();
    switch(&repo.0, "finished", true).unwrap();
}

#[test]
fn inherited_checkout_environment_does_not_redirect_git_operations() {
    let result = Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            "codex_gui::git::tests::creates_independent_worktree_and_marks_occupied_branches",
        ])
        .env("GIT_INDEX_FILE", ".git/index")
        .env("GIT_DIR", "missing-parent-checkout")
        .env("GIT_WORK_TREE", "missing-parent-worktree")
        .output()
        .unwrap();
    assert!(
        result.status.success(),
        "{}",
        String::from_utf8_lossy(&result.stdout)
    );
}

#[test]
fn worktree_choices_are_opt_in_and_preserve_ambiguous_branch_names() {
    let repo = Repo::new();
    let root = execution_path(&repo.0);
    create_worktree(&repo.0, &repo.0.join("trees"), "review").unwrap();
    assert!(run(&repo.0, &["tag", "main"]).unwrap().status.success());
    let old: GitRequest = serde_json::from_value(serde_json::json!({
        "operation":"status", "cwd":root
    }))
    .unwrap();
    let old = execute(old, &repo.0).unwrap();
    assert_eq!(old.branch.as_deref(), Some("main"));
    assert!(old
        .branches
        .iter()
        .any(|entry| entry.name == "main" && !entry.occupied));
    assert!(old.worktrees.is_none());
    let request = GitRequest::Status {
        cwd: root,
        include_worktrees: true,
        include_remote_branches: false,
    };
    let list = execute(request, &repo.0).unwrap().worktrees.unwrap();
    assert_eq!(list.len(), 2);
}

#[test]
fn remote_refs_are_opt_in_and_fetch_does_not_change_the_checkout() {
    let local = Repo::new();
    let remote = Repo::new();
    remote.git(&["branch", "topic/one"]);
    local.remote(&remote);
    let root = execution_path(&local.0);
    assert!(workspace_status(&local.0, true)
        .unwrap()
        .remote_branches
        .unwrap()
        .is_empty());
    let request =
        serde_json::from_value(serde_json::json!({"operation":"fetch","cwd":root})).unwrap();
    let fetched = execute(request, &local.0).unwrap();
    assert_eq!(fetched.branch.as_deref(), Some("main"));
    assert_eq!(fetched.branches.len(), 1);
    assert!(fetched
        .remote_branches
        .unwrap()
        .iter()
        .any(|item| item.name == "origin/topic/one"));
    local.git(&["remote", "set-head", "origin", "main"]);
    let old = serde_json::to_value(status(&local.0).unwrap()).unwrap();
    assert!(old.get("remoteBranches").is_none());
    let request = serde_json::from_value(serde_json::json!({
        "operation": "status", "cwd": root, "includeRemoteBranches": true
    }))
    .unwrap();
    let expanded = execute(request, &local.0).unwrap();
    let options = expanded.remote_branches.unwrap();
    assert_eq!(options.len(), 2);
    assert_eq!(options[1].reference, "refs/remotes/origin/topic/one");
    assert_eq!(options[1].local_branch, "topic/one");
    assert!(options[1].create && !options[1].occupied);
}

#[test]
fn remote_checkout_reuses_tracking_branches_without_moving_them_or_discarding_edits() {
    let local = Repo::new();
    let remote = Repo::new();
    let reference = "refs/remotes/origin/topic/one";
    remote.git(&["branch", "topic/one"]);
    local.remote(&remote);
    local.git(&["fetch", "origin"]);
    local.git(&["branch", "origin/topic/one"]);
    fs::write(local.0.join("untracked.txt"), "keep").unwrap();
    let state = local.checkout_remote(reference, "topic/one").unwrap();
    assert_eq!(state.branch.as_deref(), Some("topic/one"));
    assert_eq!(
        local.git(&["rev-parse", "--symbolic-full-name", "@{upstream}"]),
        reference
    );
    local.git(&["commit", "--allow-empty", "-m", "local work"]);
    let tip = local.git(&["rev-parse", "HEAD"]);
    switch(&local.0, "main", false).unwrap();
    local.checkout_remote(reference, "topic/one").unwrap();
    assert_eq!(local.git(&["rev-parse", "HEAD"]), tip);
    local.git(&["branch", "-m", "alias"]);
    switch(&local.0, "main", false).unwrap();
    assert!(local.checkout_remote(reference, "topic/one").is_err());
    local.checkout_remote(reference, "alias").unwrap();
    assert_eq!(
        fs::read_to_string(local.0.join("untracked.txt")).unwrap(),
        "keep"
    );
    assert_eq!(local.git(&["rev-parse", "HEAD"]), tip);
}

#[test]
fn remote_checkout_revalidates_destinations_and_respects_other_worktrees() {
    let local = Repo::new();
    let remote = Repo::new();
    let reference = "refs/remotes/origin/main";
    local.remote(&remote);
    local.git(&["fetch", "origin"]);
    local.git(&["remote", "set-head", "origin", "main"]);
    let original = local.git(&["rev-parse", "HEAD"]);
    for invalid in [
        "--detach",
        "refs/heads/main",
        "refs/remotes/origin/HEAD",
        "refs/remotes/ghost/main",
    ] {
        assert!(local.checkout_remote(invalid, "main-origin").is_err());
    }
    assert!(local
        .checkout_remote(reference, "--discard-changes")
        .is_err());
    assert!(local.checkout_remote(reference, "main").is_err());
    assert!(local.checkout_remote(reference, "unrelated").is_err());
    let selected = local.checkout_remote(reference, "main-origin").unwrap();
    assert_eq!(selected.branch.as_deref(), Some("main-origin"));
    assert_eq!(local.git(&["rev-parse", "refs/heads/main"]), original);
    switch(&local.0, "main", false).unwrap();
    let path = local.0.join("linked");
    local.git(&["worktree", "add", &execution_path(&path), "main-origin"]);
    let options = workspace_status(&local.0, true)
        .unwrap()
        .remote_branches
        .unwrap();
    assert_eq!(options.len(), 1);
    assert!(options[0].occupied && !options[0].create);
    assert!(matches!(
        local.checkout_remote(reference, "main-origin"),
        Err(GitError::Checkout)
    ));
    assert_eq!(tool::current_branch(&local.0).as_deref(), Some("main"));
}

#[test]
fn remote_checkout_avoids_branch_prefix_collisions_and_handles_nested_remote_names() {
    let local = Repo::new();
    let remote = Repo::new();
    local.git(&["branch", "topic"]);
    local.git(&["branch", "topic-one-team-origin"]);
    local.git(&["branch", "release/one"]);
    remote.git(&["branch", "topic/one"]);
    remote.git(&["branch", "release"]);
    local.git(&["remote", "add", "team/origin", &execution_path(&remote.0)]);
    local.git(&["fetch", "team/origin"]);
    let topic = "refs/remotes/team/origin/topic/one";
    local
        .checkout_remote(topic, "topic-one-team-origin-2")
        .unwrap();
    assert_eq!(
        local.git(&["rev-parse", "--symbolic-full-name", "@{upstream}"]),
        topic
    );
    let release = "refs/remotes/team/origin/release";
    local
        .checkout_remote(release, "release-team-origin")
        .unwrap();
    assert_eq!(
        local.git(&["rev-parse", "--symbolic-full-name", "@{upstream}"]),
        release
    );
}

#[test]
fn refused_remote_checkout_keeps_local_files_and_does_not_create_a_branch() {
    let local = Repo::new();
    let remote = Repo::new();
    remote.git(&["switch", "-c", "topic"]);
    fs::write(remote.0.join("file.txt"), "remote").unwrap();
    remote.git(&["commit", "-am", "remote"]);
    local.remote(&remote);
    local.git(&["fetch", "origin"]);
    fs::write(local.0.join("file.txt"), "local").unwrap();
    assert!(matches!(
        local.checkout_remote("refs/remotes/origin/topic", "topic"),
        Err(GitError::Checkout)
    ));
    assert_eq!(
        fs::read_to_string(local.0.join("file.txt")).unwrap(),
        "local"
    );
    assert_eq!(status(&local.0).unwrap().branches.len(), 1);
    assert_eq!(tool::current_branch(&local.0).as_deref(), Some("main"));
}
