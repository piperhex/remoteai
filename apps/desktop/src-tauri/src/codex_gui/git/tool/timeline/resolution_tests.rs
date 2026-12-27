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

fn stopped_queue(rebase: bool) -> Repo {
    let repo = Repo::new(true);
    repo.git(&["switch", "-c", "source"]);
    repo.write(PATH, "source\n");
    repo.git(&["commit", "-am", "first"]);
    let first = head(&repo);
    repo.write("visible.txt", "tracked at original tip\n");
    repo.write("private.bin", "queued version\n");
    repo.git(&["add", "visible.txt", "private.bin"]);
    repo.git(&["commit", "-m", "queued private subject"]);
    let last = head(&repo);
    repo.git(&["switch", "main"]);
    repo.write(PATH, "main\n");
    repo.write(".gitignore", "private.bin\nother.cache\n");
    repo.git(&["add", ".gitignore"]);
    repo.git(&["commit", "-am", "upstream"]);
    let status = if rebase {
        repo.git(&["switch", "source"]);
        run(&repo.0, &["rebase", "--merge", "main"]).unwrap()
    } else {
        run(&repo.0, &["cherry-pick", &first, &last]).unwrap()
    };
    assert!(!status.status.success());
    repo
}

#[test]
fn abort_and_skip_do_not_overwrite_untracked_or_ignored_files() {
    for (rebase, mode) in [(true, "abort"), (true, "skip"), (false, "skip")] {
        let repo = stopped_queue(rebase);
        let before = head(&repo);
        let pending = json!({"action":"integration","mode":mode,"version":state(&repo)["version"]});
        for path in ["private.bin", "visible.txt"] {
            repo.write(path, "keep local\0content");
            assert!(matches!(
                call(&repo, pending.clone()),
                Err(GitError::Workspace("client.gitExtras.keepLocal"))
            ));
            assert_eq!(fs::read(repo.0.join(path)).unwrap(), b"keep local\0content");
            assert_eq!(head(&repo), before);
            fs::remove_file(repo.0.join(path)).unwrap();
        }
        repo.write("other.cache", "unrelated ignored data");
        repo.write("notes.txt", "unrelated new file");
        call(&repo, pending).unwrap();
        assert_eq!(
            fs::read(repo.0.join("other.cache")).unwrap(),
            b"unrelated ignored data"
        );
        assert_eq!(
            fs::read(repo.0.join("notes.txt")).unwrap(),
            b"unrelated new file"
        );
        assert_eq!(
            fs::read(repo.0.join("private.bin")).unwrap(),
            b"queued version\n"
        );
    }
}

#[test]
fn changed_todo_and_original_branch_invalidate_prior_recovery_confirmation() {
    let repo = stopped_queue(true);
    let directory = integration::git_path(&repo.0, "rebase-merge").unwrap();
    let todo = directory.join("git-rebase-todo");
    let contents = fs::read(&todo).unwrap();
    let before = state(&repo);
    assert!(!before.to_string().contains("queued private subject"));
    let skip = json!({"action":"integration","mode":"skip","version":before["version"]});
    fs::write(&todo, b"break\n").unwrap();
    assert!(matches!(call(&repo, skip), Err(GitError::ConflictChanged)));
    fs::write(&todo, &contents).unwrap();
    let abort = json!({"action":"integration","mode":"abort","version":state(&repo)["version"]});
    repo.git(&["update-ref", "refs/heads/source", "HEAD"]);
    assert!(matches!(call(&repo, abort), Err(GitError::ConflictChanged)));
    assert!(directory.is_dir());
    choose(&repo, "theirs");
    let continuation = integration::read(&repo.0).unwrap().unwrap();
    fs::write(todo, b"break\n").unwrap();
    assert!(matches!(
        integration::resume(&repo.0, &continuation.version),
        Err(GitError::ConflictChanged)
    ));
}

#[test]
fn binary_side_confirmation_is_bound_to_the_symbolic_branch_even_at_the_same_commit() {
    let repo = conflict(true, false);
    repo.git(&["branch", "same-tip"]);
    let before = state(&repo);
    let bytes = fs::read(repo.0.join(PATH)).unwrap();
    repo.git(&["symbolic-ref", "HEAD", "refs/heads/same-tip"]);
    assert!(matches!(
        call(
            &repo,
            json!({"action":"acceptSide","path":PATH,"side":"theirs",
        "version":before["selected"]["version"]})
        ),
        Err(GitError::ConflictChanged)
    ));
    assert_eq!(fs::read(repo.0.join(PATH)).unwrap(), bytes);
}

#[test]
fn abort_rechecks_binary_contents_even_with_preserved_file_length_and_time() {
    let repo = conflict(true, false);
    let input = json!({"action":"integration","mode":"abort","version":state(&repo)["version"]});
    let file = repo.0.join(PATH);
    let stamp = filetime::FileTime::from_last_modification_time(&fs::metadata(&file).unwrap());
    let mut bytes = fs::read(&file).unwrap();
    bytes[0] ^= 1;
    fs::write(&file, &bytes).unwrap();
    filetime::set_file_mtime(&file, stamp).unwrap();
    assert!(matches!(call(&repo, input), Err(GitError::ConflictChanged)));
    assert_eq!(fs::read(file).unwrap(), bytes);
    assert!(integration::read_git(&repo.0).unwrap().is_some());
}
