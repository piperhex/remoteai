use super::super::{action_tests::remote_pair, tests::Repo};
use super::tests::{destination, info, perform};
use super::*;
use serde_json::json;

#[test]
fn first_commit_can_be_preflighted_before_initial_publication() {
    let remote = Repo::new(false);
    remote.git(&["symbolic-ref", "HEAD", "refs/heads/other"]);
    let local = Repo::new(false);
    local.git(&[
        "remote",
        "add",
        "origin",
        &crate::codex_gui::platform::execution_path(&remote.0),
    ]);
    let target = destination(&local, "main");
    perform(&local, json!({"action":"checkPush", "destination":target})).unwrap();
    assert!(changes::head(&local.0).is_none());
    local.write("README.md", "intro\n");
    local.git(&["add", "README.md"]);
    local.git(&["commit", "-m", "initial"]);
    perform(
        &local,
        json!({"action":"push", "destination":target, "setUpstream":true}),
    )
    .unwrap();
    assert_eq!(
        changes::head(&local.0),
        output(&remote.0, &["rev-parse", "refs/heads/main"]).ok()
    );
    assert_eq!(info(&local)["upstream"]["target"], "main");
}

#[test]
fn matching_tag_name_does_not_change_the_branch_or_default_push_target() {
    let (remote, local) = remote_pair();
    local.git(&["tag", "work"]);
    let state = info(&local);
    assert_eq!(state["branch"], "work");
    assert_eq!(state["upstream"]["target"], "published");
    let target = destination(&local, "published");
    perform(
        &local,
        json!({"action":"push", "destination":target, "setUpstream":false}),
    )
    .unwrap();
    assert!(output(
        &remote.0,
        &["rev-parse", "--verify", "refs/heads/heads/work"]
    )
    .is_err());
}

#[test]
fn push_another_local_branch_pins_its_tip_without_switching_the_checkout() {
    let (remote, local) = remote_pair();
    let base = changes::head(&local.0).unwrap();
    local.git(&["branch", "topic"]);
    local.write("one.txt", "not published\n");
    local.git(&["commit", "-am", "local only"]);
    let mut target = destination(&local, "released-topic");
    target["source"] = json!({"branch":"topic","id":base});
    let request = json!({"action":"push", "destination":target, "setUpstream":true});
    perform(&local, request).unwrap();
    assert_eq!(
        output(&remote.0, &["rev-parse", "released-topic"]).unwrap(),
        base
    );
    assert_eq!(
        output(&local.0, &["symbolic-ref", "--short", "HEAD"]).unwrap(),
        "work"
    );
    assert_eq!(
        output(&local.0, &["rev-parse", "--abbrev-ref", "topic@{u}"]).unwrap(),
        "origin/released-topic"
    );
    local.git(&["branch", "-f", "topic", "HEAD"]);
    target["target"] = json!("next");
    assert!(matches!(
        perform(
            &local,
            json!({"action":"push","destination":target,"setUpstream":false})
        ),
        Err(GitError::Changed)
    ));
    assert!(output(&remote.0, &["rev-parse", "--verify", "next"]).is_err());
}

#[test]
fn push_verifies_the_actual_configured_push_endpoint() {
    let (fetch, local) = remote_pair();
    let push = Repo::new(true);
    push.git(&["branch", "occupied"]);
    local.git(&[
        "remote",
        "set-url",
        "--push",
        "origin",
        &crate::codex_gui::platform::execution_path(&push.0),
    ]);
    let target = destination(&local, "occupied");
    assert_eq!(target["expected"], serde_json::Value::Null);
    assert!(info(&local)["remotes"][0]["differentPush"]
        .as_bool()
        .unwrap());
    let old = changes::head(&push.0);
    assert!(matches!(
        perform(&local, json!({"action":"checkPush","destination":target})),
        Err(GitError::Sync("client.gitSync.targetChanged"))
    ));
    assert_eq!(output(&push.0, &["rev-parse", "occupied"]).ok(), old);
    assert!(output(&fetch.0, &["rev-parse", "--verify", "occupied"]).is_err());
}

#[test]
fn multiple_push_endpoints_are_rejected_before_publishing() {
    let (first, local) = remote_pair();
    let second = Repo::new(true);
    for repo in [&first, &second] {
        local.git(&[
            "remote",
            "set-url",
            "--add",
            "--push",
            "origin",
            &crate::codex_gui::platform::execution_path(&repo.0),
        ]);
    }
    let target = destination(&local, "new");
    assert!(matches!(
        perform(
            &local,
            json!({"action":"push", "destination":target,"setUpstream":false})
        ),
        Err(GitError::Sync("client.gitSync.multipleUrls"))
    ));
    for repo in [&first, &second] {
        assert!(output(&repo.0, &["rev-parse", "--verify", "new"]).is_err());
    }
}

#[test]
fn unsafe_clone_inputs_and_invalid_depth_leave_the_empty_folder_untouched() {
    let dir = tempfile::tempdir().unwrap();
    let cwd = dir.path().canonicalize().unwrap();
    for url in [
        "http://unknown.invalid/project",
        "file:///other",
        "ext::unknown",
        "https://oauth2:password@unknown.invalid/project",
    ] {
        assert!(matches!(
            remotes::clone_into(&cwd, url, None, true),
            Err(GitError::Sync("client.gitSync.invalidUrl"))
        ));
    }
    for depth in [0, 1_000_001] {
        assert!(matches!(
            remotes::clone_into(&cwd, "https://unknown.invalid/project", Some(depth), false),
            Err(GitError::Sync("client.gitSync.invalidDepth"))
        ));
    }
    assert_eq!(std::fs::read_dir(&cwd).unwrap().count(), 0);
}

#[test]
fn no_unmerged_or_occupied_branch_can_be_removed() {
    let local = Repo::new(true);
    local.git(&["switch", "-c", "topic"]);
    local.write("one.txt", "topic only\n");
    local.git(&["commit", "-am", "topic"]);
    let id = changes::head(&local.0).unwrap();
    local.git(&["switch", "main"]);
    let request = json!({"action":"deleteBranch","branch":"topic","id":id});
    assert!(matches!(
        perform(&local, request.clone()),
        Err(GitError::Sync("client.gitSync.unmerged"))
    ));
    local.git(&["worktree", "add", "other", "topic"]);
    assert!(matches!(perform(&local, request), Err(GitError::Checkout)));
    assert_eq!(output(&local.0, &["rev-parse", "topic"]).unwrap(), id);
}
