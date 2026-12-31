use super::{execute, GitError, Request};
use crate::codex_gui::git::{output, tool::tests::Repo};
use serde_json::{json, Value};

pub(super) fn call(repo: &Repo, input: Value) -> Result<Value, GitError> {
    let request: Request = serde_json::from_value(input).unwrap();
    Ok(serde_json::to_value(execute(&repo.0, request)?).unwrap())
}

pub(super) fn head(repo: &Repo) -> String {
    output(&repo.0, &["rev-parse", "HEAD"]).unwrap()
}

fn make_commit(repo: &Repo, file: &str, text: &str, subject: &str) -> String {
    repo.write(file, text);
    repo.git(&["add", "--", file]);
    repo.git(&["commit", "-m", subject]);
    head(repo)
}

fn search(repo: &Repo, filters: Value) -> Result<Vec<Value>, GitError> {
    let result = call(repo, json!({"action":"search","filters":filters,"skip":0}))?;
    assert_eq!(result["kind"], "history");
    Ok(result["history"]["commits"].as_array().unwrap().clone())
}

#[test]
fn highlight_uses_patch_equivalence_and_branch_reachability() {
    let repo = Repo::new(true);
    let initial = head(&repo);
    repo.git(&["switch", "-c", "topic"]);
    let picked = make_commit(&repo, "first", "picked\n", "first");
    let missing = make_commit(&repo, "second", "missing\n", "second");
    repo.git(&["switch", "main"]);
    make_commit(&repo, "unrelated", "separate\n", "diverge");
    repo.git(&["cherry-pick", &picked]);
    assert_ne!(head(&repo), picked);
    let request = json!({"action":"unpicked", "branch":"topic"});
    assert!(serde_json::from_value::<Request>(request.clone())
        .unwrap()
        .is_read());
    let result = call(&repo, request).unwrap();
    assert_eq!(result, json!({"kind":"unpicked", "hashes":[missing]}));
    let rows = search(&repo, json!({"branch":"topic"})).unwrap();
    assert_eq!(rows[0]["onCurrentBranch"], false);
    assert_eq!(rows[1]["onCurrentBranch"], false);
    assert_eq!(rows[2]["hash"], initial);
    assert_eq!(rows[2]["onCurrentBranch"], true);
    assert!(call(&repo, json!({"action":"unpicked", "branch":"HEAD~1"})).is_err());
}

#[test]
fn search_filters_the_repository_before_paging_and_resolves_exact_refs() {
    let repo = Repo::new(true);
    let initial = head(&repo);
    repo.git(&["tag", "v1.0"]);
    repo.git(&["switch", "-c", "feature/topic"]);
    let hash = make_commit(&repo, "新 [1].txt", "new\n", "Needle [a]");
    repo.git(&["switch", "main"]);
    for index in 0..3 {
        make_commit(
            &repo,
            "one.txt",
            &format!("{index}\n"),
            &format!("new {index}"),
        );
    }
    let result = search(
        &repo,
        json!({
            "text":"needle [a]", "author":"test", "branch":"feature/topic", "path":"新 [1].txt",
            "since":"1980-01-01","until":"2090-12-31"
        }),
    )
    .unwrap();
    assert_eq!(result.len(), 1);
    assert_eq!(result[0]["hash"], hash);
    assert!(
        search(&repo, json!({"text":"needle [a]", "matchCase":true}))
            .unwrap()
            .is_empty()
    );
    assert!(search(&repo, json!({"branch":"main", "text":hash}))
        .unwrap()
        .is_empty());
    assert!(search(&repo, json!({"text":"new", "since":"2090-01-01"}))
        .unwrap()
        .is_empty());
    assert_eq!(
        search(&repo, json!({"text":&hash[..8]})).unwrap()[0]["hash"],
        hash
    );
    for (target, expected) in [
        ("v1.0", &initial),
        ("feature/topic", &hash),
        (&hash[..12], &hash),
    ] {
        let result = call(&repo, json!({"action":"resolve","target":target})).unwrap();
        assert_eq!(result["commit"]["hash"], *expected);
    }
    let page = call(
        &repo,
        json!({"action":"search", "filters":{"text":"new"}, "skip":2}),
    )
    .unwrap();
    assert_eq!(page["history"]["commits"][0]["subject"], "new 0");
    let details = call(&repo, json!({"action":"details","commit":hash})).unwrap();
    assert_eq!(details["details"]["branches"], json!(["feature/topic"]));
    assert_eq!(details["details"]["message"], "Needle [a]");
}

#[test]
fn rejects_arbitrary_revisions_and_invalid_query_grammar() {
    let repo = Repo::new(true);
    for target in [
        "--exec=touch x",
        "HEAD~1",
        "HEAD:one.txt",
        "refs/stash",
        "..",
        "a\nb",
        "@{0}",
    ] {
        assert!(call(&repo, json!({"action":"resolve","target":target})).is_err());
    }
    for filters in [
        json!({"path":"../one.txt"}),
        json!({"since":"bad"}),
        json!({"since":"2025-02-01","until":"2025-01-01"}),
        json!({"author":"a\nb"}),
        json!({"branch":"--all"}),
        json!({"path":".git/config"}),
    ] {
        assert!(search(&repo, filters).is_err());
    }
    for action in ["search", "compare", "apply"] {
        assert!(
            serde_json::from_value::<Request>(json!({"action":action,"args":["status"]})).is_err()
        );
    }
}

#[test]
fn refuses_ambiguous_branch_targets_and_unrelated_editor_input() {
    let repo = Repo::new(true);
    let current = make_commit(&repo, "one.txt", "next\n", "next");
    let payload = json!({"action":"apply","mode":"rebase","steps":[],"message":"unused",
        "branch":"main","head":current,"commit":current});
    assert!(matches!(call(&repo, payload), Err(GitError::Selection)));
    repo.git(&["tag", "main", "HEAD^"]);
    // The short name is now ambiguous even as Git's implicit branch starting point.
    repo.git(&["branch", "heads/main", &current]);
    let target = json!({"action":"apply","mode":"undo","branch":"heads/main","head":current,
        "commit":current});
    assert!(matches!(
        call(&repo, target),
        Err(GitError::RevisionChanged)
    ));
    assert_eq!(head(&repo), current);
    assert_eq!(
        output(&repo.0, &["rev-parse", "refs/heads/heads/main"]).unwrap(),
        current
    );
}

#[test]
fn compare_two_commits_or_against_workspace_does_not_modify_files() {
    let repo = Repo::new(true);
    let initial = head(&repo);
    let next = make_commit(&repo, "one.txt", "committed\n", "update one");
    repo.write("one.txt", "draft\n");
    let result = call(&repo, json!({"action":"compare","from":initial,"to":next})).unwrap();
    assert!(result["diff"]["text"]
        .as_str()
        .unwrap()
        .contains("+committed"));
    let result = call(
        &repo,
        json!({"action":"compare","from":next,"path":"one.txt"}),
    )
    .unwrap();
    assert!(result["diff"]["text"].as_str().unwrap().contains("+draft"));
    assert!(call(
        &repo,
        json!({"action":"compare","from":next,"path":"../two.txt"})
    )
    .is_err());
    assert_eq!(head(&repo), next);
}

#[test]
fn cherry_pick_and_revert_validate_pinned_branch_and_clean_workspace() {
    let repo = Repo::new(true);
    let initial = head(&repo);
    repo.git(&["switch", "-c", "topic"]);
    let feature = make_commit(&repo, "one.txt", "topic\n", "topic");
    repo.git(&["switch", "main"]);
    let pick = json!({"action":"apply","branch":"main","head":initial,"commit":feature,"mode":"cherryPick"});
    repo.write("two.txt", "draft\n");
    assert!(matches!(
        call(&repo, pick.clone()),
        Err(GitError::Timeline("client.gitTimeline.cleanRequired"))
    ));
    repo.git(&["restore", "two.txt"]);
    call(&repo, pick.clone()).unwrap();
    assert!(matches!(call(&repo, pick), Err(GitError::RevisionChanged)));
    assert_eq!(output(&repo.0, &["show", "HEAD:one.txt"]).unwrap(), "topic");
    let selected = head(&repo);
    call(
        &repo,
        json!({"action":"apply","branch":"main","head":selected,"commit":selected,"mode":"revert"}),
    )
    .unwrap();
    assert_eq!(output(&repo.0, &["show", "HEAD:one.txt"]).unwrap(), "one");
}

#[test]
fn undo_is_local_only_preserves_staging_and_pins_backup() {
    let repo = Repo::new(true);
    let first = head(&repo);
    let next = make_commit(&repo, "one.txt", "amended\n", "update");
    let undo = json!({"action":"apply","branch":"main","head":next,"commit":next,"mode":"undo"});
    repo.git(&["update-ref", "refs/remotes/origin/main", &next]);
    assert!(matches!(
        call(&repo, undo.clone()),
        Err(GitError::Timeline("client.gitTimeline.published"))
    ));
    repo.git(&["update-ref", "refs/remotes/origin/main", &first]);
    let done = call(&repo, undo).unwrap();
    assert_eq!(done["backup"], next);
    assert_eq!(head(&repo), first);
    assert_eq!(output(&repo.0, &["show", ":one.txt"]).unwrap(), "amended");
    assert_eq!(
        output(
            &repo.0,
            &[
                "for-each-ref",
                "--format=%(objectname)",
                "refs/remoteai/history/"
            ]
        )
        .unwrap(),
        next
    );
    assert_eq!(search(&repo, json!({})).unwrap().len(), 1);
}

#[test]
fn reword_and_interactive_fixup_keep_original_tree_and_reject_unknown_steps() {
    let repo = Repo::new(true);
    let before = make_commit(&repo, "one.txt", "1\n", "before");
    let tip = make_commit(&repo, "two.txt", "2\n", "tip");
    let original_tree = output(&repo.0, &["rev-parse", "HEAD^{tree}"]).unwrap();
    let text = "edited [a] $HOME 'quoted' 你好\n\n# literal";
    call(
        &repo,
        json!({"action":"apply","branch":"main","head":tip,
        "commit":before,"mode":"reword","message":text}),
    )
    .unwrap();
    assert_eq!(
        output(&repo.0, &["log", "-1", "--format=%s", "HEAD^"]).unwrap(),
        "edited [a] $HOME 'quoted' 你好"
    );
    let current = head(&repo);
    let first = output(&repo.0, &["rev-parse", "HEAD^"]).unwrap();
    let plan = call(&repo, json!({"action":"plan","commit":first})).unwrap();
    assert_eq!(plan["commits"][1]["hash"], current);
    let mut input = json!({"action":"apply","branch":"main","head":current,"commit":first,"mode":"rebase",
        "steps":[{"commit":first,"operation":"pick"},{"commit":tip,"operation":"fixup"}]});
    assert!(matches!(
        call(&repo, input.clone()),
        Err(GitError::Timeline("client.gitTimeline.invalidPlan"))
    ));
    input["steps"][1]["commit"] = json!(current);
    input["steps"][1]["operation"] = json!("exec");
    assert!(serde_json::from_value::<Request>(input.clone()).is_err());
    input["steps"][1]["operation"] = json!("fixup");
    call(&repo, input).unwrap();
    assert_eq!(
        output(&repo.0, &["rev-list", "--count", "HEAD"]).unwrap(),
        "2"
    );
    assert_eq!(
        output(&repo.0, &["rev-parse", "HEAD^{tree}"]).unwrap(),
        original_tree
    );
}
