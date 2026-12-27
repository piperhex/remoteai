use super::{tests::*, GitError};
use crate::codex_gui::git::{
    output, run,
    tool::{conflicts, integration, tests::Repo},
};
use serde_json::{json, Value};
use std::fs;

const PATH: &str = "one.txt";

fn conflict(binary: bool, deleted: bool) -> Repo {
    let repo = Repo::new(true);
    repo.git(&["switch", "-c", "incoming"]);
    if deleted {
        repo.git(&["rm", PATH]);
    } else {
        repo.write(
            PATH,
            if binary {
                "other\0version"
            } else {
                "incoming\n"
            },
        );
    }
    repo.git(&["commit", "-am", "incoming"]);
    repo.git(&["switch", "main"]);
    repo.write(PATH, if binary { "own\0version" } else { "ours\n" });
    repo.git(&["commit", "-am", "current"]);
    assert!(!run(&repo.0, &["merge", "incoming"])
        .unwrap()
        .status
        .success());
    repo
}

fn state(repo: &Repo) -> Value {
    call(repo, json!({"action":"conflicts","path":PATH})).unwrap()["state"].clone()
}

fn choose(repo: &Repo, side: &str) {
    call(
        repo,
        json!({"action":"acceptSide","path":PATH,"side":side,
        "version":state(repo)["selected"]["version"]}),
    )
    .unwrap();
}

fn reopen(repo: &Repo) {
    let resolved = state(repo);
    assert_eq!(resolved["resolved"], json!([PATH]));
    call(
        repo,
        json!({"action":"reopen","path":PATH,"version":resolved["selected"]["version"]}),
    )
    .unwrap();
    assert_eq!(state(repo)["unresolved"], json!([PATH]));
}

#[test]
fn binary_sides_roundtrip_exact_bytes_and_reopen() {
    let repo = conflict(true, false);
    let before = state(&repo);
    assert_eq!(before["integration"], "merge");
    assert_eq!(before["selected"]["ours"], true);
    assert_eq!(before["selected"]["theirs"], true);
    choose(&repo, "theirs");
    assert_eq!(fs::read(repo.0.join(PATH)).unwrap(), b"other\0version");
    assert_eq!(
        run(&repo.0, &["show", ":one.txt"]).unwrap().stdout,
        b"other\0version"
    );
    reopen(&repo);
    choose(&repo, "ours");
    assert_eq!(fs::read(repo.0.join(PATH)).unwrap(), b"own\0version");
    let current = integration::read(&repo.0).unwrap().unwrap();
    integration::resume(&repo.0, &current.version).unwrap();
    assert!(integration::read(&repo.0).unwrap().is_none());
}

#[test]
fn explicit_deletion_can_be_reopened_before_merge_is_completed() {
    let repo = conflict(false, true);
    assert_eq!(state(&repo)["selected"]["theirs"], false);
    choose(&repo, "theirs");
    assert!(!repo.0.join(PATH).exists());
    reopen(&repo);
    let conflict = conflicts::read(&repo.0, PATH).unwrap();
    assert_eq!(conflict.ours.as_deref(), Some("ours\n"));
    assert!(conflict.theirs.is_none());
}

#[test]
fn rejects_stale_whole_file_snapshot_and_leaves_new_edits_untouched() {
    let repo = conflict(true, false);
    let previous = state(&repo);
    repo.write(PATH, "my local draft");
    assert!(matches!(
        call(
            &repo,
            json!({"action":"acceptSide","path":PATH,"side":"theirs",
        "version":previous["selected"]["version"]})
        ),
        Err(GitError::ConflictChanged)
    ));
    assert_eq!(fs::read(repo.0.join(PATH)).unwrap(), b"my local draft");
    choose(&repo, "ours");
    repo.write(PATH, "new changes");
    let current = state(&repo);
    assert!(matches!(
        call(
            &repo,
            json!({"action":"reopen","path":PATH,
        "version":current["selected"]["version"]})
        ),
        Err(GitError::Changed)
    ));
    assert_eq!(fs::read(repo.0.join(PATH)).unwrap(), b"new changes");
    assert!(call(
        &repo,
        json!({"action":"reopen","path":"../bad","version":""})
    )
    .is_err());
}

#[test]
fn abort_is_bound_to_the_exact_integration_and_rebase_skip_completes() {
    let repo = conflict(false, false);
    let merge = state(&repo);
    let initial = head(&repo);
    assert!(call(
        &repo,
        json!({"action":"integration","mode":"skip","version":merge["version"]})
    )
    .is_err());
    choose(&repo, "theirs");
    assert!(matches!(
        call(
            &repo,
            json!({"action":"integration","mode":"abort","version":merge["version"]})
        ),
        Err(GitError::ConflictChanged)
    ));
    call(
        &repo,
        json!({"action":"integration","mode":"abort","version":state(&repo)["version"]}),
    )
    .unwrap();
    assert_eq!(head(&repo), initial);
    assert_eq!(fs::read(repo.0.join(PATH)).unwrap(), b"ours\n");
    assert!(!run(&repo.0, &["rebase", "incoming"])
        .unwrap()
        .status
        .success());
    let rebase = state(&repo);
    assert_eq!(rebase["integration"], "rebase");
    call(
        &repo,
        json!({"action":"integration","mode":"skip","version":rebase["version"]}),
    )
    .unwrap();
    assert_eq!(
        head(&repo),
        output(&repo.0, &["rev-parse", "incoming"]).unwrap()
    );
    assert!(integration::read(&repo.0).unwrap().is_none());
}
