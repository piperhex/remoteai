use super::*;
use crate::codex_gui::git::tool::staging;

fn reviewed(repo: &Repo, path: &str, scope: &str, ignore: bool) -> Value {
    let file = &selected(repo, &[path])[0];
    let head = changes::head(&repo.0);
    let request =
        json!({"action":"diff","scope":scope,"head":head,"file":file,"ignoreWhitespace":ignore});
    let diff = staging::execute(&repo.0, serde_json::from_value(request).unwrap()).unwrap();
    let digest = &serde_json::to_value(diff).unwrap()["digest"];
    json!({"kind":"staging","head":head,"file":file,"scope":scope,"digest":digest,"ignoreWhitespace":ignore})
}

fn blame(repo: &Repo, target: &Value, side: &str) -> Result<Value> {
    let request: Request = serde_json::from_value(json!({
        "action":"diffBlame","target":target,"side":side,
    }))
    .unwrap();
    assert!(matches!(request.access(), Access::Read));
    assert!(!request.changes_worktree());
    execute(&repo.0, request).map(|value| serde_json::to_value(value).unwrap())
}

fn authors(data: &Value) -> Vec<&str> {
    assert_eq!(data["kind"], "diffBlame");
    let mut names = Vec::new();
    for range in data["ranges"].as_array().unwrap() {
        assert_eq!(range["start"], names.len() + 1);
        let author = range["commit"]
            .as_u64()
            .map(|index| data["commits"][index as usize]["author"].as_str().unwrap())
            .unwrap_or("-");
        names.extend(std::iter::repeat_n(
            author,
            range["count"].as_u64().unwrap() as usize,
        ));
    }
    names
}

#[test]
fn mixed_changes_use_index_lines_and_validate_the_review_before_reading() {
    let repo = Repo::new(true);
    repo.write("one.txt", "one\ntwo\nthree\n");
    repo.git(&[
        "commit",
        "--author=小明 <dev@example.invalid>",
        "--date=2026-11-01T04:05:06+0530",
        "-am",
        "other",
    ]);
    repo.write("one.txt", "one\nstaged\nthree\n");
    repo.git(&["add", "one.txt"]);
    repo.write("one.txt", " extra\none\nstaged\nthree  \n");
    let index_before = repo.0.join(".git/index");
    let original = fs::read(&index_before).unwrap();
    let mut staged = reviewed(&repo, "one.txt", "staged", false);
    let unstaged = reviewed(&repo, "one.txt", "unstaged", true);
    let combined = json!({"kind":"working","path":"one.txt","version":unstaged["file"]["version"]});
    let base = blame(&repo, &staged, "left").unwrap();
    assert_eq!(authors(&base), ["Test", "小明", "小明"]);
    let commit = base["commits"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["author"] == "小明")
        .unwrap();
    assert_eq!(commit["timezone"], "+0530");
    assert_eq!(
        commit["time"],
        chrono::DateTime::parse_from_rfc3339("2026-11-01T04:05:06+05:30")
            .unwrap()
            .timestamp()
    );
    assert_eq!(commit["summary"], "other");
    assert_eq!(
        authors(&blame(&repo, &staged, "right").unwrap()),
        ["Test", "-", "小明"]
    );
    assert_eq!(
        authors(&blame(&repo, &unstaged, "left").unwrap()),
        ["Test", "-", "小明"]
    );
    assert_eq!(
        authors(&blame(&repo, &combined, "left").unwrap()),
        ["Test", "小明", "小明"]
    );
    for target in [&unstaged, &combined] {
        assert_eq!(
            authors(&blame(&repo, target, "right").unwrap()),
            ["-", "Test", "-", "-"]
        );
    }
    assert_eq!(fs::read(&index_before).unwrap(), original);
    staged["digest"] = json!("stale");
    assert!(matches!(
        blame(&repo, &staged, "left"),
        Err(GitError::Workspace("client.gitBlame.changed"))
    ));
    repo.write("one.txt", "changed again\n");
    for target in [&unstaged, &combined] {
        assert!(matches!(
            blame(&repo, target, "right"),
            Err(GitError::Workspace("client.gitBlame.changed"))
        ));
    }
}

#[test]
fn follows_renames_and_deletions_on_both_sides_of_an_old_commit() {
    let repo = Repo::new(true);
    let path = "中文 [a].txt";
    repo.write("one.txt", "one\ntwo\nthree\nfour\nfive\n");
    repo.git(&["commit", "-am", "before rename"]);
    repo.git(&["mv", "one.txt", path]);
    repo.write(path, "one\ntwo\nthree\nnew\nfive\n");
    repo.git(&["add", "."]);
    let staged = reviewed(&repo, path, "staged", false);
    assert_eq!(
        authors(&blame(&repo, &staged, "right").unwrap()),
        ["Test", "Test", "Test", "-", "Test"]
    );
    repo.git(&[
        "commit",
        "--author=Sam <sam@example.invalid>",
        "-m",
        "rename",
    ]);
    let rename = json!({"kind":"revision","path":path,"commit":head(&repo)});
    repo.git(&["rm", "--", path]);
    let deleted = reviewed(&repo, path, "staged", false);
    assert_eq!(authors(&blame(&repo, &deleted, "left").unwrap())[3], "Sam");
    repo.git(&["commit", "-m", "delete"]);
    let removed = json!({"kind":"revision","path":path,"commit":head(&repo)});
    repo.write(path, "unrelated\n");
    assert_eq!(
        authors(&blame(&repo, &rename, "left").unwrap()),
        ["Test"; 5]
    );
    assert_eq!(authors(&blame(&repo, &rename, "right").unwrap())[3], "Sam");
    assert_eq!(authors(&blame(&repo, &removed, "left").unwrap())[3], "Sam");
    assert!(authors(&blame(&repo, &removed, "right").unwrap()).is_empty());
    let target = serde_json::from_value(removed).unwrap();
    assert!(matches!(
        context::read(&repo.0, target, true),
        Err(GitError::File)
    ));
    assert_eq!(
        fs::read_to_string(repo.0.join(path)).unwrap(),
        "unrelated\n"
    );
}

#[test]
fn saved_changes_use_the_original_base_even_after_a_new_commit() {
    for shelf in [false, true] {
        let repo = Repo::new(true);
        repo.write("one.txt", "one\nsaved\n");
        save(&repo, &["one.txt"], shelf).unwrap();
        let id = &dispatch(&repo, json!({"action":"saves"})).unwrap()["saves"][0]["id"];
        let target = json!({"kind":"saved","path":"one.txt","id":id});
        repo.write("one.txt", "modified\nsaved\n");
        repo.git(&["commit", "-am", "new commit"]);
        let current = head(&repo);
        let index = repo.0.join(".git/index");
        let before = fs::read(&index).unwrap();
        assert_eq!(authors(&blame(&repo, &target, "left").unwrap()), ["Test"]);
        assert_eq!(
            authors(&blame(&repo, &target, "right").unwrap()),
            ["Test", "-"]
        );
        assert_eq!(current, head(&repo));
        assert_eq!(fs::read(&index).unwrap(), before);
        assert!(changes::read(&repo.0).unwrap().files.is_empty());
    }
}

#[test]
fn legacy_shelf_without_an_anchor_stays_readable_without_borrowing_head_authors() {
    let repo = Repo::new(true);
    repo.write("one.txt", "one\nsaved\n");
    save(&repo, &["one.txt"], true).unwrap();
    let data = dispatch(&repo, json!({"action":"saves"})).unwrap();
    let id = data["saves"][0]["id"].as_str().unwrap();
    let name = id.strip_prefix("shelf:").unwrap();
    let file = repo
        .0
        .join(".git/remoteai-shelves")
        .join(format!("{name}.json"));
    let mut record: Value = serde_json::from_slice(&fs::read(&file).unwrap()).unwrap();
    record.as_object_mut().unwrap().remove("base");
    fs::write(&file, serde_json::to_vec(&record).unwrap()).unwrap();
    let target = json!({"kind":"saved","path":"one.txt","id":id});
    let result = dispatch(&repo, json!({"action":"diffContext","target":target})).unwrap();
    assert_eq!(result["text"], "one\nsaved\n");
    assert!(blame(&repo, &target, "left").is_err());
    assert!(blame(&repo, &target, "right").is_err());
}

#[test]
fn linked_checkout_blame_uses_the_checked_out_branch_without_touching_its_index() {
    let repo = Repo::new(true);
    let worktree = tempfile::tempdir().unwrap();
    let path = worktree.path().join("linked");
    repo.git(&["worktree", "add", "-b", "review", path.to_str().unwrap()]);
    let linked = Repo(path);
    linked.write("one.txt", "other\n");
    linked.git(&[
        "commit",
        "--author=Sam <sam@example.invalid>",
        "-am",
        "branch",
    ]);
    linked.write("one.txt", "other\nedit\n");
    let target = reviewed(&linked, "one.txt", "unstaged", false);
    let status = output(&linked.0, &["status", "--porcelain"]).unwrap();
    assert_eq!(
        authors(&blame(&linked, &target, "right").unwrap()),
        ["Sam", "-"]
    );
    assert_eq!(authors(&blame(&linked, &target, "left").unwrap()), ["Sam"]);
    assert_eq!(
        status,
        output(&linked.0, &["status", "--porcelain"]).unwrap()
    );
    assert!(changes::read(&repo.0).unwrap().files.is_empty());
}

#[test]
fn treats_new_files_as_uncommitted_and_never_accepts_arbitrary_git_arguments() {
    let repo = Repo::new(false);
    let path = "-new.txt";
    repo.write(path, "hello\nworld");
    let file = reviewed(&repo, path, "unstaged", false);
    assert_eq!(authors(&blame(&repo, &file, "right").unwrap()), ["-", "-"]);
    repo.git(&["add", "."]);
    let staged = reviewed(&repo, path, "staged", false);
    assert_eq!(
        authors(&blame(&repo, &staged, "right").unwrap()),
        ["-", "-"]
    );
    repo.git(&["commit", "-m", "first"]);
    let target = json!({"kind":"revision","path":path,"commit":head(&repo)});
    assert!(authors(&blame(&repo, &target, "left").unwrap()).is_empty());
    assert_eq!(
        authors(&blame(&repo, &target, "right").unwrap()),
        ["Test", "Test"]
    );
    for name in ["", "../outside", ".git/config", "not-in-commit"] {
        let bad = json!({"kind":"revision","path":name,"commit":head(&repo)});
        assert!(blame(&repo, &bad, "right").is_err());
    }
    let invalid = json!({"kind":"revision","path":path,"commit":"--help"});
    assert!(blame(&repo, &invalid, "right").is_err());
    for extra in [
        json!({"side":"other"}),
        json!({"side":"right","contents":"injected"}),
    ] {
        let mut body = json!({"action":"diffBlame","target":target});
        body.as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        assert!(serde_json::from_value::<Request>(body).is_err());
    }
}
