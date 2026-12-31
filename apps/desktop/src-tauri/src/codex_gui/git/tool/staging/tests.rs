use super::*;
use crate::codex_gui::git::{output, tool::tests::Repo};
use serde_json::{json, Value};
use std::fs;

fn file(repo: &Repo, name: &str) -> Value {
    let state = changes::read(&repo.0).unwrap();
    let file = state.files.iter().find(|file| file.path == name).unwrap();
    json!({"path":name,"version":file.version})
}

fn request(repo: &Repo, mut body: Value) -> Result<Value> {
    if body["action"] == "commit" && body.get("branch").is_none() {
        body["branch"] = json!(changes::read(&repo.0).unwrap().branch);
    }
    if body["action"] != "options" {
        body["head"] = json!(changes::head(&repo.0));
    }
    let request = serde_json::from_value(body).unwrap();
    execute(&repo.0, request).map(|response| serde_json::to_value(response).unwrap())
}

#[test]
fn switching_branches_at_the_same_head_invalidates_selected_files_and_commit_confirmation() {
    let repo = Repo::new(true);
    repo.write("one.txt", "unpublished edits\n");
    let selected = file(&repo, "one.txt");
    repo.git(&["switch", "-c", "other"]);
    let current = file(&repo, "one.txt");
    assert_ne!(selected["version"], current["version"]);
    let before = changes::head(&repo.0);
    let result = request(
        &repo,
        json!({
            "action":"commit","files":[current],"branch":"main",
            "message":"wrong branch","selection":{}
        }),
    );
    assert!(matches!(result, Err(GitError::Changed)));
    assert_eq!(changes::head(&repo.0), before);
}

fn part(repo: &Repo, path: &str, scope: &str, lines: &[&str]) -> Value {
    let result = request(
        repo,
        json!({"action":"diff","scope":scope,"file":file(repo,path)}),
    )
    .unwrap();
    assert_eq!(result["canSplit"], true, "{result}");
    let offsets: Vec<_> = result["text"]
        .as_str()
        .unwrap()
        .lines()
        .enumerate()
        .filter_map(|(index, line)| lines.contains(&line).then_some(index))
        .collect();
    assert_eq!(offsets.len(), lines.len(), "{result}");
    json!({"digest":result["digest"],"lines":offsets})
}

fn selection(path: &str, scope: &str, mut part: Value) -> Value {
    part["path"] = json!(path);
    part["scope"] = json!(scope);
    json!({"parts":[part]})
}

#[test]
fn mixed_commit_preview_and_ai_context_include_only_staged_bytes_and_selected_file() {
    let repo = Repo::new(true);
    repo.write("one.txt", "staged fix\n");
    repo.write("two.txt", "other staged\n");
    repo.git(&["add", "."]);
    repo.write("one.txt", "staged fix\ndebug only\n");
    repo.write("two.txt", "other worktree\n");
    let selected = file(&repo, "one.txt");
    let files = vec![serde_json::from_value(selected.clone()).unwrap()];
    let context = super::super::message_context::scoped(
        &repo.0,
        changes::head(&repo.0).as_deref(),
        &files,
        &Selection::default(),
    )
    .unwrap();
    let preview = request(
        &repo,
        json!({"action":"preview","files":[selected],"selection":{}}),
    )
    .unwrap();
    for text in [&context[..], preview["text"].as_str().unwrap()] {
        assert!(text.contains("+staged fix"), "{text}");
        assert!(
            !text.contains("debug only") && !text.contains("other staged"),
            "{text}"
        );
    }
    request(
        &repo,
        json!({"action":"commit","message":"only fix","selection":{},"files":[selected]}),
    )
    .unwrap();
    assert_eq!(
        output(&repo.0, &["show", "HEAD:one.txt"]).unwrap(),
        "staged fix"
    );
    assert_eq!(
        output(&repo.0, &["show", ":one.txt"]).unwrap(),
        "staged fix"
    );
    assert_eq!(
        fs::read_to_string(repo.0.join("one.txt")).unwrap(),
        "staged fix\ndebug only\n"
    );
    assert_eq!(output(&repo.0, &["show", "HEAD:two.txt"]).unwrap(), "two");
    assert_eq!(
        output(&repo.0, &["show", ":two.txt"]).unwrap(),
        "other staged"
    );
    assert_eq!(
        fs::read_to_string(repo.0.join("two.txt")).unwrap(),
        "other worktree\n"
    );
}

#[test]
fn stages_unstages_and_discards_only_selected_lines() {
    let repo = Repo::new(true);
    let path = "one.txt";
    repo.write(path, "one\nfirst\nsecond\nthird\n");
    let selected = part(&repo, path, "unstaged", &["+first", "+second"]);
    request(
        &repo,
        json!({"action":"stage","files":[file(&repo,path)],"part":selected}),
    )
    .unwrap();
    assert_eq!(
        output(&repo.0, &["show", ":one.txt"]).unwrap(),
        "one\nfirst\nsecond"
    );
    let selected = part(&repo, path, "staged", &["+first"]);
    request(
        &repo,
        json!({"action":"unstage","files":[file(&repo,path)],"part":selected}),
    )
    .unwrap();
    assert_eq!(
        output(&repo.0, &["show", ":one.txt"]).unwrap(),
        "one\nsecond"
    );
    let selected = part(&repo, path, "unstaged", &["+third"]);
    request(
        &repo,
        json!({"action":"discard","file":file(&repo,path),"part":selected}),
    )
    .unwrap();
    assert_eq!(
        output(&repo.0, &["show", ":one.txt"]).unwrap(),
        "one\nsecond"
    );
    assert_eq!(
        fs::read_to_string(repo.0.join(path)).unwrap(),
        "one\nfirst\nsecond\n"
    );
}

#[test]
fn commits_unstaged_subset_directly_and_leaves_later_edits_out() {
    let repo = Repo::new(true);
    let path = "one.txt";
    repo.write(path, "one\nready\nlater\n");
    let selected = selection(path, "unstaged", part(&repo, path, "unstaged", &["+ready"]));
    let context = super::super::message_context::scoped(
        &repo.0,
        changes::head(&repo.0).as_deref(),
        &[serde_json::from_value(file(&repo, path)).unwrap()],
        &serde_json::from_value(selected.clone()).unwrap(),
    )
    .unwrap();
    assert!(context.contains("+ready") && !context.contains("later"));
    request(
        &repo,
        json!({"action":"commit","message":"add ready","selection":selected,
        "files":[file(&repo,path)]}),
    )
    .unwrap();
    assert_eq!(
        output(&repo.0, &["show", "HEAD:one.txt"]).unwrap(),
        "one\nready"
    );
    assert_eq!(
        output(&repo.0, &["show", ":one.txt"]).unwrap(),
        "one\nready"
    );
    assert_eq!(
        fs::read_to_string(repo.0.join(path)).unwrap(),
        "one\nready\nlater\n"
    );
}

#[test]
fn commits_part_of_index_without_unstaging_the_remainder_or_staging_working_changes() {
    let repo = Repo::new(true);
    let path = "one.txt";
    repo.write(path, "one\nfirst\nsecond\n");
    repo.git(&["add", path]);
    repo.write(path, "one\nfirst\nsecond\nworking\n");
    let selected = selection(path, "staged", part(&repo, path, "staged", &["+first"]));
    request(
        &repo,
        json!({"action":"commit","message":"add first","selection":selected,
        "files":[file(&repo,path)]}),
    )
    .unwrap();
    assert_eq!(
        output(&repo.0, &["show", "HEAD:one.txt"]).unwrap(),
        "one\nfirst"
    );
    assert_eq!(
        output(&repo.0, &["show", ":one.txt"]).unwrap(),
        "one\nfirst\nsecond"
    );
    assert_eq!(
        fs::read_to_string(repo.0.join(path)).unwrap(),
        "one\nfirst\nsecond\nworking\n"
    );
}

#[test]
fn rejects_stale_diffs_wrong_side_and_offsets_outside_the_patch_without_mutation() {
    let repo = Repo::new(true);
    let path = "one.txt";
    repo.write(path, "one\nchange\n");
    let mut selected = part(&repo, path, "unstaged", &["+change"]);
    let before = fs::read(repo.0.join(".git/index")).unwrap();
    for lines in [json!([0]), json!([]), json!([900_000]), json!([6, 6])] {
        selected["lines"] = lines;
        assert!(request(
            &repo,
            json!({"action":"stage","files":[file(&repo,path)],"part":selected})
        )
        .is_err());
    }
    let stale = part(&repo, path, "unstaged", &["+change"]);
    repo.write(path, "one\nnew change\n");
    assert!(matches!(
        request(
            &repo,
            json!({"action":"stage","files":[file(&repo,path)],"part":stale})
        ),
        Err(GitError::Changed)
    ));
    assert!(request(
        &repo,
        json!({"action":"unstage","files":[file(&repo,path)]})
    )
    .is_err());
    assert_eq!(fs::read(repo.0.join(".git/index")).unwrap(), before);
}

#[test]
fn untracked_literal_paths_and_unborn_indexes_can_be_staged_unstaged_and_committed() {
    let repo = Repo::new(false);
    let path = "新 [1].txt";
    repo.write(path, "ready\nlater\n");
    let selected = part(&repo, path, "unstaged", &["+ready"]);
    request(
        &repo,
        json!({"action":"stage","files":[file(&repo,path)],"part":selected}),
    )
    .unwrap();
    assert_eq!(output(&repo.0, &["show", ":新 [1].txt"]).unwrap(), "ready");
    request(
        &repo,
        json!({"action":"unstage","files":[file(&repo,path)]}),
    )
    .unwrap();
    assert!(output(&repo.0, &["ls-files"]).unwrap().is_empty());
    request(&repo, json!({"action":"stage","files":[file(&repo,path)]})).unwrap();
    request(
        &repo,
        json!({"action":"commit","files":[file(&repo,path)],"message":"initial","selection":{}}),
    )
    .unwrap();
    assert_eq!(
        output(&repo.0, &["show", "HEAD:新 [1].txt"]).unwrap(),
        "ready\nlater"
    );
}

#[test]
fn staged_rename_preserves_later_edits_and_recreated_sources_require_explicit_handling() {
    let repo = Repo::new(true);
    repo.git(&["mv", "one.txt", "renamed.txt"]);
    repo.write("renamed.txt", "edited\n");
    repo.write("one.txt", "new local file\n");
    let request_body = json!({"action":"commit","files":[file(&repo,"renamed.txt")],"message":"rename","selection":{}});
    assert!(request(&repo, request_body).is_err());
    fs::remove_file(repo.0.join("one.txt")).unwrap();
    request(
        &repo,
        json!({"action":"commit","files":[file(&repo,"renamed.txt")],
        "message":"rename","selection":{}}),
    )
    .unwrap();
    assert_eq!(
        output(&repo.0, &["show", "HEAD:renamed.txt"]).unwrap(),
        "one"
    );
    assert!(output(&repo.0, &["show", "HEAD:one.txt"]).is_err());
    assert_eq!(
        fs::read_to_string(repo.0.join("renamed.txt")).unwrap(),
        "edited\n"
    );
}

#[test]
fn options_and_amend_validate_identity_and_preserve_hooks() {
    let repo = Repo::new(true);
    repo.write("template.md", "Summary\n# internal comment\n");
    repo.git(&["config", "commit.template", "template.md"]);
    let opts = request(&repo, json!({"action":"options"})).unwrap();
    assert_eq!(opts["template"], "Summary");
    assert_eq!(opts["messages"][0], "initial");
    repo.write("one.txt", "edited\n");
    let selected = file(&repo, "one.txt");
    let body = json!({"action":"commit","files":[selected],"message":"edited",
        "selection":{"author":"invalid\nidentity","amend":true}});
    assert!(request(&repo, body).is_err());
    request(
        &repo,
        json!({"action":"commit","files":[selected],"message":"edited",
        "selection":{"author":"Other <other@example.invalid>","amend":true,"signOff":true}}),
    )
    .unwrap();
    assert_eq!(
        output(&repo.0, &["rev-list", "--count", "HEAD"]).unwrap(),
        "1"
    );
    assert_eq!(
        output(&repo.0, &["log", "-1", "--format=%an"]).unwrap(),
        "Other"
    );
    assert!(output(&repo.0, &["log", "-1", "--format=%B"])
        .unwrap()
        .contains("Signed-off-by: Test"));
}

#[test]
fn edited_source_uses_revision_check_and_never_overwrites_a_newer_file() {
    let repo = Repo::new(true);
    let path = "one.txt";
    repo.write(path, "original edit\n");
    let selected = file(&repo, path);
    let source = request(&repo, json!({"action":"source","file":selected})).unwrap();
    assert_eq!(source["text"], "original edit\n");
    let save = json!({"action":"save","file":selected,"text":"saved edit\n","revision":source["revision"]});
    request(&repo, save).unwrap();
    assert!(request(
        &repo,
        json!({"action":"save","file":file(&repo,path),
        "text":"stale overwrite\n","revision":source["revision"]})
    )
    .is_err());
    assert_eq!(
        fs::read_to_string(repo.0.join(path)).unwrap(),
        "saved edit\n"
    );
}

#[test]
fn autosave_continues_after_reverting_to_head_and_rejects_stale_edits() {
    let repo = Repo::new(true);
    let path = "one.txt";
    repo.write(path, "changed\r\n");
    let selected = file(&repo, path);
    let source = request(&repo, json!({"action":"source","file":selected})).unwrap();
    let result = request(
        &repo,
        json!({"action":"save","file":selected,"text":"one\n","revision":source["revision"]}),
    )
    .unwrap();
    assert_eq!(result["kind"], "done");
    assert!(changes::read(&repo.0).unwrap().files.is_empty());
    let edit = |saved: &Value, path: &str| {
        json!({"action":"save","file":{"path":path,"version":saved["version"]},
            "revision":saved["revision"],"text":"continued\r\n"})
    };
    let next = edit(&result["saved"], path);
    assert!(request(&repo, edit(&result["saved"], "two.txt")).is_err());
    let second = request(&repo, next.clone()).unwrap();
    assert_eq!(fs::read(repo.0.join(path)).unwrap(), b"continued\r\n");
    assert!(request(&repo, next).is_err());
    let guard = edit(&second["saved"], path);
    repo.write(path, "external change\n");
    assert!(request(&repo, guard).is_err());
    assert_eq!(fs::read(repo.0.join(path)).unwrap(), b"external change\n");
}

#[test]
fn autosave_does_not_cross_branches_or_index_updates() {
    for switch in [false, true] {
        let repo = Repo::new(true);
        repo.write("one.txt", "edit\n");
        let file = file(&repo, "one.txt");
        let source = request(&repo, json!({"action":"source","file":file})).unwrap();
        let result = request(
            &repo,
            json!({"action":"save","file":file,"text":"saved\n","revision":source["revision"]}),
        )
        .unwrap();
        let saved = &result["saved"];
        let checkout = ["switch", "-c", "other"];
        let stage = ["add", "one.txt"];
        repo.git(if switch { &checkout } else { &stage });
        let next = json!({"action":"save","file":{"path":"one.txt","version":saved["version"]},
            "revision":saved["revision"],"text":"stale"});
        assert!(matches!(request(&repo, next), Err(GitError::Changed)));
        assert_eq!(fs::read(repo.0.join("one.txt")).unwrap(), b"saved\n");
    }
}

#[test]
fn discard_keeps_crlf_and_never_rewrites_the_index() {
    let repo = Repo::new(true);
    repo.git(&["config", "core.autocrlf", "true"]);
    let path = "one.txt";
    repo.write(path, "one\r\nkeep\r\ndiscard\r\n");
    let before = fs::read(repo.0.join(".git/index")).unwrap();
    let selected = part(&repo, path, "unstaged", &["+discard"]);
    let body = json!({"action":"discard","file":file(&repo,path),"part":selected});
    request(&repo, body).unwrap();
    assert_eq!(fs::read(repo.0.join(path)).unwrap(), b"one\r\nkeep\r\n");
    assert_eq!(fs::read(repo.0.join(".git/index")).unwrap(), before);
}

#[test]
fn discard_can_restore_a_deleted_file_and_rejects_an_untracked_file() {
    let repo = Repo::new(true);
    fs::remove_file(repo.0.join("one.txt")).unwrap();
    let selected = part(&repo, "one.txt", "unstaged", &["-one"]);
    let body = json!({"action":"discard","file":file(&repo,"one.txt"),"part":selected});
    request(&repo, body).unwrap();
    assert_eq!(fs::read(repo.0.join("one.txt")).unwrap(), b"one\n");
    repo.write("note.txt", "not tracked\n");
    let selected = part(&repo, "note.txt", "unstaged", &["+not tracked"]);
    let body = json!({"action":"discard","file":file(&repo,"note.txt"),"part":selected});
    assert!(request(&repo, body).is_err());
    assert_eq!(fs::read(repo.0.join("note.txt")).unwrap(), b"not tracked\n");
}

#[test]
fn interrupted_publication_never_replaces_an_external_index_or_removes_the_new_lock() {
    let repo = Repo::new(true);
    let index = repo.0.join(".git/index");
    let lock = repo.0.join(".git/index.lock");
    let external = b"external writer";
    {
        let tx = commit::IndexTransaction::new(&repo.0).unwrap();
        fs::write(&index, external).unwrap();
        assert!(matches!(tx.publish(), Err(GitError::Changed)));
        fs::write(&lock, b"new lock").unwrap();
        assert!(matches!(tx.publish(), Err(GitError::Locked)));
    }
    assert_eq!(fs::read(lock).unwrap(), b"new lock");
    assert_eq!(fs::read(index).unwrap(), external);
}

#[test]
fn rejecting_hook_keeps_partial_selection_and_all_original_staging_intact() {
    let repo = Repo::new(true);
    let hooks = repo.0.join(".git").join("hooks");
    fs::create_dir_all(&hooks).unwrap();
    let hook = hooks.join("pre-commit");
    fs::write(&hook, "#!/bin/sh\nexit 1\n").unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&hook, fs::Permissions::from_mode(0o755)).unwrap();
    }
    repo.git(&["config", "core.hooksPath", hooks.to_str().unwrap()]);
    repo.write("two.txt", "unrelated\n");
    repo.git(&["add", "two.txt"]);
    repo.write("one.txt", "one\nincluded\nexcluded\n");
    let part = selection(
        "one.txt",
        "unstaged",
        part(&repo, "one.txt", "unstaged", &["+included"]),
    );
    let before = fs::read(repo.0.join(".git/index")).unwrap();
    let head = changes::head(&repo.0);
    let body = json!({"action":"commit","selection":part,"files":[file(&repo,"one.txt")],"message":"reject"});
    assert!(matches!(request(&repo, body), Err(GitError::Commit)));
    assert_eq!(changes::head(&repo.0), head);
    assert_eq!(fs::read(repo.0.join(".git/index")).unwrap(), before);
    assert_eq!(
        fs::read(repo.0.join("one.txt")).unwrap(),
        b"one\nincluded\nexcluded\n"
    );
    assert!(!repo.0.join(".git/index.lock").exists());
}
