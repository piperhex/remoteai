use super::{tests::*, GitError};
use crate::codex_gui::git::tool::tests::Repo;
use serde_json::json;
use sha2::{Digest, Sha256};

#[test]
fn editor_history_follows_renames_and_reads_previous_file_without_checkout() {
    let repo = Repo::new(true);
    let origin = head(&repo);
    repo.git(&["mv", "one.txt", "new [1].txt"]);
    repo.git(&["commit", "-m", "rename"]);
    let renamed = head(&repo);
    repo.write("new [1].txt", "one\nsecond line\n");
    repo.git(&["commit", "-am", "add"]);
    let current = head(&repo);
    let path = repo.0.join("new [1].txt");
    let list = call(&repo, json!({"action":"fileHistory","path":path,"skip":0})).unwrap();
    assert_eq!(list["head"], current);
    assert_eq!(list["history"]["commits"].as_array().unwrap().len(), 3);
    let old = call(
        &repo,
        json!({"action":"revisionFile","path":path,"commit":renamed,"previous":true}),
    )
    .unwrap();
    assert_eq!(old["path"], "one.txt");
    assert_eq!(old["text"], "one\n");
    assert_eq!(old["commit"]["hash"], origin);
    assert_eq!(head(&repo), current);
    assert!(matches!(
        call(
            &repo,
            json!({"action":"revisionFile","path":path,"commit":renamed,"head":origin})
        ),
        Err(GitError::Changed)
    ));
    let sibling = Repo::new(true);
    assert!(call(
        &repo,
        json!({"action":"fileHistory","path":sibling.0.join("one.txt"),"skip":0})
    )
    .is_err());
}

#[test]
fn line_history_maps_pending_insertions_and_never_forwards_remote_tokens() {
    let repo = Repo::new(true);
    let initial = head(&repo);
    repo.git(&[
        "remote",
        "add",
        "origin",
        "https://ignored:secret@github.com/owner/repo.git?token=hidden",
    ]);
    repo.write("one.txt", "one\nadded\n");
    repo.git(&["commit", "-am", "add line"]);
    let second = head(&repo);
    let text = "draft\none\nadded\n";
    repo.write("one.txt", text);
    let revision = format!("{:x}", Sha256::digest(text.as_bytes()));
    let list = |line: usize| {
        call(
            &repo,
            json!({"action":"fileHistory","path":"one.txt","skip":0,
        "range":{"start":line,"end":line},"revision":revision}),
        )
    };
    assert!(matches!(
        list(1),
        Err(GitError::Timeline("client.gitTimeline.newLines"))
    ));
    let first = list(2).unwrap();
    assert_eq!(first["history"]["commits"][0]["hash"], initial);
    assert_eq!(
        first["link"],
        format!("https://github.com/owner/repo/blob/{second}/one.txt#L1")
    );
    assert_eq!(list(3).unwrap()["history"]["commits"][0]["hash"], second);
    repo.write("one.txt", "changed again\n");
    assert!(matches!(list(2), Err(GitError::Changed)));
}
