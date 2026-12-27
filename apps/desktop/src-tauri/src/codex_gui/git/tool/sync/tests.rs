use super::super::{
    action_tests::{remote_commit, remote_pair},
    repositories,
    tests::Repo,
};
use super::*;
use serde_json::{json, Value};

pub(super) fn info(repo: &Repo) -> Value {
    let response = inspect(&repo.0).unwrap();
    serde_json::to_value(response).unwrap()["repository"].clone()
}

fn snapshot(repo: &Repo) -> Value {
    json!({
        "head": changes::head(&repo.0),
        "branch": branches::current(&repo.0)
    })
}

pub(super) fn perform(repo: &Repo, mut action: Value) -> Result<Value> {
    if action.get("snapshot").is_none() {
        action["snapshot"] = snapshot(repo);
    }
    let request = serde_json::from_value(action).unwrap();
    execute(&repo.0, request).map(|response| serde_json::to_value(response).unwrap())
}

pub(super) fn destination(repo: &Repo, target: &str) -> Value {
    json!({
        "remote": "origin", "target": target, "version": info(repo)["remotes"][0]["version"],
        "expected": output(&repo.0, &["rev-parse", "--verify", &format!("refs/remotes/origin/{target}")]).ok()
    })
}

#[test]
fn first_publish_sets_upstream_and_previews_only_unpublished_commits() {
    let (remote, local) = remote_pair();
    local.git(&["switch", "-c", "feature/sync"]);
    local.write("one.txt", "published\n");
    local.git(&["commit", "-am", "publish selected"]);
    let target = destination(&local, "feature/sync");
    assert_eq!(target["expected"], Value::Null);
    let preview = perform(
        &local,
        json!({
            "action":"preview", "destination":target, "incoming":false, "skip":0
        }),
    )
    .unwrap();
    assert_eq!(preview["total"], 1);
    assert_eq!(preview["commits"][0]["subject"], "publish selected");
    perform(&local, json!({"action":"checkPush", "destination":target})).unwrap();
    assert!(output(&remote.0, &["rev-parse", "--verify", "feature/sync"]).is_err());
    perform(
        &local,
        json!({"action":"push", "destination":target, "setUpstream":true}),
    )
    .unwrap();
    assert_eq!(
        info(&local)["upstream"],
        json!({"remote":"origin", "target":"feature/sync"})
    );
    assert_eq!(
        output(&remote.0, &["rev-parse", "feature/sync"]).ok(),
        changes::head(&local.0)
    );
    assert_ne!(
        output(&remote.0, &["rev-parse", "published"]).ok(),
        changes::head(&local.0)
    );
}

#[test]
fn stale_remote_and_branch_movements_never_push_and_no_credentials_leave_the_host() {
    let (remote, local) = remote_pair();
    let target = destination(&local, "published");
    let request = json!({"action":"push","setUpstream":false,"destination":target});
    let before = snapshot(&local);
    remote_commit(&remote, "advance.txt");
    let moved = changes::head(&remote.0);
    local.write("one.txt", "local\n");
    local.git(&["commit", "-am", "local"]);
    assert!(matches!(
        perform(&local, request.clone()),
        Err(GitError::Sync("client.gitSync.targetChanged"))
    ));
    assert_eq!(
        changes::head(&local.0).as_deref(),
        Some(output(&local.0, &["rev-parse", "work"]).unwrap().as_str())
    );
    assert_eq!(output(&remote.0, &["rev-parse", "published"]).ok(), moved);
    let mut stale = request.clone();
    stale["snapshot"] = before;
    assert!(matches!(perform(&local, stale), Err(GitError::Changed)));
    local.git(&[
        "remote",
        "set-url",
        "origin",
        "https://secret@example.invalid/team/repo.git",
    ]);
    assert!(!info(&local).to_string().contains("secret"));
    assert!(matches!(perform(&local, request), Err(GitError::Changed)));
}

#[test]
fn pull_requires_review_of_new_remote_tip_and_preserves_local_edits() {
    let (remote, local) = remote_pair();
    let old = destination(&local, "published");
    let before = changes::head(&local.0);
    local.write("one.txt", "staged\n");
    local.git(&["add", "one.txt"]);
    local.write("one.txt", "working\n");
    local.write("other.txt", "untracked\n");
    remote_commit(&remote, "new.txt");
    let pull = |target: Value| json!({"action":"pull", "destination":target, "method":"ffOnly","update":false});
    assert!(matches!(
        perform(&local, pull(old)),
        Err(GitError::Sync("client.gitSync.targetChanged"))
    ));
    assert_eq!(changes::head(&local.0), before);
    let target = destination(&local, "published");
    let preview = perform(
        &local,
        json!({"action":"preview", "destination":target,"incoming":true,"skip":0}),
    )
    .unwrap();
    assert_eq!(preview["total"], 1);
    perform(&local, pull(target)).unwrap();
    assert_eq!(changes::head(&remote.0), changes::head(&local.0));
    assert_eq!(output(&local.0, &["show", ":one.txt"]).unwrap(), "staged");
    assert_eq!(
        std::fs::read_to_string(local.0.join("one.txt")).unwrap(),
        "working\n"
    );
    assert!(local.0.join("other.txt").is_file());
}

#[test]
fn fast_forward_rejects_divergence_and_rebase_accepts_it() {
    let (remote, local) = remote_pair();
    remote_commit(&remote, "new.txt");
    local.write("one.txt", "local\n");
    local.git(&["commit", "-am", "local"]);
    local.git(&["fetch", "origin"]);
    let target = destination(&local, "published");
    let before = changes::head(&local.0);
    let preview = perform(
        &local,
        json!({"action":"preview","incoming":false,"skip":0,"destination":target}),
    )
    .unwrap();
    assert_eq!(preview["diverged"], true);
    assert!(matches!(
        perform(&local, json!({"action":"checkPush","destination":target})),
        Err(GitError::Sync("client.gitSync.needsPull"))
    ));
    let action = |method: &str| {
        json!({"action":"integrate", "reference":"refs/remotes/origin/published",
        "id":target["expected"],"method":method})
    };
    assert!(matches!(
        perform(&local, action("ffOnly")),
        Err(GitError::Sync("client.gitSync.notFastForward"))
    ));
    assert_eq!(changes::head(&local.0), before);
    perform(&local, action("rebase")).unwrap();
    assert_eq!(
        output(&local.0, &["rev-parse", "HEAD^"]).ok(),
        changes::head(&remote.0)
    );
}

#[test]
fn branch_and_tag_actions_verify_exact_refs_and_restore_the_original_objects() {
    let (remote, local) = remote_pair();
    let head = changes::head(&local.0).unwrap();
    perform(
        &local,
        json!({"action":"createBranch","from":head,"branch":"try","checkout":true}),
    )
    .unwrap();
    assert_eq!(snapshot(&local)["branch"], "try");
    perform(
        &local,
        json!({"action":"renameBranch","id":head,"branch":"try","name":"trial"}),
    )
    .unwrap();
    let delete = json!({"action":"deleteBranch","id":head,"branch":"trial"});
    assert!(perform(&local, delete.clone()).is_err());
    perform(
        &local,
        json!({"action":"switchBranch","reference":"refs/heads/work","id":head}),
    )
    .unwrap();
    perform(&local, delete).unwrap();
    let restore = json!({"action":"restore","reference":"refs/heads/trial","id":head});
    perform(&local, restore.clone()).unwrap();
    assert!(perform(&local, restore).is_err());
    assert_eq!(output(&local.0, &["rev-parse", "trial"]).unwrap(), head);
    perform(
        &local,
        json!({"action":"createTag","from":head,"tag":"release","message":"tag body"}),
    )
    .unwrap();
    let id = output(&local.0, &["rev-parse", "release"]).unwrap();
    assert_ne!(id, head);
    let version = destination(&local, "published")["version"].clone();
    perform(
        &local,
        json!({"action":"pushTag","remote":"origin","version":version,"tag":"release","id":id}),
    )
    .unwrap();
    assert_eq!(output(&remote.0, &["rev-parse", "release"]).unwrap(), id);
    assert!(perform(
        &local,
        json!({"action":"deleteTag","tag":"release","id":head})
    )
    .is_err());
    perform(
        &local,
        json!({"action":"deleteTag","tag":"release","id":id}),
    )
    .unwrap();
    perform(
        &local,
        json!({"action":"restore","reference":"refs/tags/release","id":id}),
    )
    .unwrap();
    assert_eq!(output(&local.0, &["rev-parse", "release"]).unwrap(), id);
    assert!(perform(
        &local,
        json!({"action":"restore","reference":"refs/remotes/origin/try","id":head})
    )
    .is_err());
}

#[test]
fn compare_branches_and_worktree_use_literal_paths_and_reject_stale_input() {
    let local = Repo::new(true);
    let base = changes::head(&local.0).unwrap();
    local.write("new [1].txt", "new file\n");
    local.git(&["add", "new [1].txt"]);
    local.git(&["commit", "-m", "new file"]);
    let head = changes::head(&local.0).unwrap();
    let mut request = json!({"action":"compare", "from":base,"to":head});
    assert_eq!(
        perform(&local, request.clone()).unwrap()["files"][0]["path"],
        "new [1].txt"
    );
    request["path"] = json!("new [1].txt");
    assert!(perform(&local, request.clone()).unwrap()["text"]
        .as_str()
        .unwrap()
        .contains("+new file"));
    local.write("new [1].txt", "changed\n");
    request["to"] = Value::Null;
    request["from"] = json!(head);
    assert!(perform(&local, request.clone()).unwrap()["text"]
        .as_str()
        .unwrap()
        .contains("+changed"));
    request["path"] = json!(":(glob)*");
    assert!(perform(&local, request.clone()).is_err());
    request["from"] = json!("--help");
    assert!(perform(&local, request).is_err());
}

#[test]
fn remote_edits_are_versioned_and_reject_unsafe_urls() {
    let repo = Repo::new(true);
    for bad in [
        "--help",
        "file:///tmp/repo",
        "ext::echo",
        "https://user:token@example.invalid/repo",
    ] {
        assert!(perform(
            &repo,
            json!({"action":"addRemote","name":"origin","url":bad})
        )
        .is_err());
    }
    perform(
        &repo,
        json!({"action":"addRemote","name":"origin","url":"https://example.invalid/repo"}),
    )
    .unwrap();
    let old = info(&repo)["remotes"][0]["version"].clone();
    perform(
        &repo,
        json!({"action":"editRemote","remote":"origin","version":old,"url":"git@host:team/repo"}),
    )
    .unwrap();
    assert!(perform(
        &repo,
        json!({"action":"removeRemote","remote":"origin","version":old})
    )
    .is_err());
    let version = info(&repo)["remotes"][0]["version"].clone();
    perform(
        &repo,
        json!({"action":"removeRemote","remote":"origin","version":version}),
    )
    .unwrap();
    assert_eq!(info(&repo)["remotes"], json!([]));
}

#[test]
fn scan_only_returns_opt_in_nested_repositories_and_unmap_preserves_contents() {
    let parent = Repo::new(true);
    parent.git(&["init", "-b", "main", "nested/child"]);
    parent.git(&["init", "-b", "main", "node_modules/skip"]);
    assert_eq!(
        perform(&parent, json!({"action":"scan"})).unwrap()["paths"],
        json!(["nested/child"])
    );
    assert_eq!(repositories::read(&parent.0).unwrap().len(), 1);
    let add =
        |path: &str, include| json!({"action":"mapRepository", "path":path, "include":include});
    for bad in ["../other", ".git", "one.txt", "nested//child", "missing"] {
        assert!(perform(&parent, add(bad, true)).is_err());
    }
    perform(&parent, add("nested/child", true)).unwrap();
    let entries = repositories::read(&parent.0).unwrap();
    assert_eq!(entries.len(), 2);
    assert!(entries[1].independent && entries[1].available);
    assert!(perform(&parent, add("nested/child", true)).is_err());
    perform(&parent, add("nested/child", false)).unwrap();
    assert_eq!(repositories::read(&parent.0).unwrap().len(), 1);
    assert!(parent.0.join("nested/child/.git").is_dir());
}

#[test]
fn initialization_only_targets_a_new_project_and_no_destructive_clone_is_possible() {
    let dir = tempfile::tempdir().unwrap();
    let cwd = dir.path().canonicalize().unwrap();
    std::fs::write(cwd.join("keep.txt"), "keep").unwrap();
    assert!(remotes::clone_into(&cwd, "https://example.invalid/x", None, false).is_err());
    assert!(remotes::init(&cwd, "--wrong").is_err());
    remotes::init(&cwd, "trunk").unwrap();
    assert!(remotes::init(&cwd, "other").is_err());
    assert_eq!(
        output(&cwd, &["symbolic-ref", "--short", "HEAD"]).unwrap(),
        "trunk"
    );
    assert_eq!(
        std::fs::read_to_string(cwd.join("keep.txt")).unwrap(),
        "keep"
    );
}
