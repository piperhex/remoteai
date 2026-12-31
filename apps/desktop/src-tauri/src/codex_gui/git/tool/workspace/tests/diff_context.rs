use super::*;
use crate::codex_gui::git::tool::staging;

fn context(repo: &Repo, target: Value, preview: bool) -> Result<Value> {
    let request: Request =
        serde_json::from_value(json!({"action":"diffContext","target":target,"preview":preview}))
            .unwrap();
    assert!(matches!(request.access(), Access::Read));
    assert!(!request.changes_worktree());
    execute(&repo.0, request).map(|value| serde_json::to_value(value).unwrap())
}

fn source() -> String {
    (1..=180)
        .map(|n| format!("export const number{n} = {n};\n"))
        .collect()
}

#[test]
fn revision_reads_the_selected_commit_after_rename_deletion_and_checkout_changes() {
    let repo = Repo::new(true);
    let name = "调整 [1].ts";
    repo.write("one.txt", &source());
    repo.git(&["commit", "-am", "original"]);
    repo.git(&["mv", "one.txt", name]);
    let text = source()
        .replace("= 30;", "= 300;\n// inserted")
        .replace("= 170;", "= 171;");
    repo.write(name, &text);
    repo.git(&["commit", "-am", "rename and edit"]);
    let commit = head(&repo);
    let target = json!({"kind":"revision","path":name,"commit":commit});
    repo.git(&["rm", "--", name]);
    repo.git(&["commit", "-m", "remove"]);
    let after = head(&repo);
    let result = context(&repo, target.clone(), true).unwrap();
    assert_eq!(result["text"], text);
    assert_eq!(result["lines"], 181);
    repo.write(name, "different checkout\n");
    assert_eq!(context(&repo, target, false).unwrap()["text"], text);
    assert_eq!(head(&repo), after);
    assert_eq!(
        fs::read_to_string(repo.0.join(name)).unwrap(),
        "different checkout\n"
    );
    for path in ["one.txt", "two.txt", "../outside", "", ".git/config"] {
        assert!(context(
            &repo,
            json!({"kind":"revision","path":path,"commit":commit}),
            false
        )
        .is_err());
    }
    assert!(context(
        &repo,
        json!({"kind":"revision","path":name,"commit":"--help"}),
        false
    )
    .is_err());
}

#[test]
fn large_revisions_only_send_the_line_count_until_requested_and_reject_binary_data() {
    let repo = Repo::new(true);
    let text = source().repeat(24);
    repo.write("one.txt", &text);
    fs::write(repo.0.join("two.txt"), b"image\0data").unwrap();
    repo.git(&["commit", "-am", "large"]);
    let target = json!({"kind":"revision","path":"one.txt","commit":head(&repo)});
    assert_eq!(
        context(&repo, target.clone(), true).unwrap(),
        json!({"kind":"diffContext","lines":4320})
    );
    assert_eq!(context(&repo, target, false).unwrap()["text"], text);
    assert!(context(
        &repo,
        json!({"kind":"revision","path":"two.txt","commit":head(&repo)}),
        false
    )
    .is_err());
}

fn reviewed(repo: &Repo, scope: &str, ignore: bool) -> Value {
    let file = &selected(repo, &["one.txt"])[0];
    let request = json!({"action":"diff","scope":scope,"head":head(repo),"file":file,"ignoreWhitespace":ignore});
    let diff = staging::execute(&repo.0, serde_json::from_value(request).unwrap()).unwrap();
    let digest = &serde_json::to_value(diff).unwrap()["digest"];
    json!({"kind":"staging","file":file,"scope":scope,"head":head(repo),"digest":digest,"ignoreWhitespace":ignore})
}

// Mirror the mobile Git fixture. The first and last gaps gain a blank and the middle gap loses one.
fn large_file(working: bool) -> String {
    let mut lines: Vec<_> = (0..99_998)
        .map(|i| char::from(b'a' + (i % 26) as u8).to_string())
        .collect();
    if working {
        lines[9] = "const first = 10;".into();
        lines[99_974] = "const last = 22;".into();
        lines.insert(1, String::new());
        lines.insert(99_994, String::new());
    } else {
        lines[9] = "const first = 1;".into();
        lines[99_974] = "const last = 2;".into();
        lines.insert(4_000, String::new());
    }
    lines.join("\n") + "\n"
}

#[test]
fn ignored_blanks_at_the_context_limit_preserve_the_exact_staged_offset() {
    let repo = Repo::new(true);
    let base = large_file(false);
    let working = large_file(true);
    repo.write("one.txt", &base);
    repo.git(&["add", "one.txt"]);
    repo.write("one.txt", &working);
    let ignored = reviewed(&repo, "unstaged", true);
    assert_eq!(
        context(&repo, ignored.clone(), true).unwrap(),
        json!({"kind":"diffContext","lines":100_000})
    );
    let result = context(&repo, ignored, false).unwrap();
    let text = result["text"].as_str().unwrap();
    assert_eq!(text.lines().nth(99_975), Some("const last = 22;"));
    assert!(text == working);

    // Switch off filtering and check just the addition selected in the phone and browser journeys.
    let full = reviewed(&repo, "unstaged", false);
    let stage = json!({
        "action":"stage", "files":[full["file"]], "head":full["head"],
        "part":{"digest":full["digest"], "lines":[32]}
    });
    staging::execute(&repo.0, serde_json::from_value(stage).unwrap()).unwrap();
    let expected = base.replace("const last = 2;\n", "const last = 2;\nconst last = 22;\n");
    let index = crate::codex_gui::git::run(&repo.0, &["show", ":one.txt"]).unwrap();
    assert!(index.status.success() && index.stdout == expected.as_bytes());
    assert!(fs::read(repo.0.join("one.txt")).unwrap() == working.as_bytes());
}

#[test]
fn mixed_changes_never_show_working_text_in_the_index_and_require_the_exact_patch() {
    let repo = Repo::new(true);
    repo.write("one.txt", &source());
    repo.git(&["commit", "-am", "base"]);
    let index = source()
        .replace("= 30;", "= 42;")
        .replace("= 135;", "= 170;");
    repo.write("one.txt", &index);
    repo.git(&["add", "one.txt"]);
    let work = index.replace("= 74;", "= 708;").replace("= 89;", "=  89;");
    repo.write("one.txt", &work);
    let staged = reviewed(&repo, "staged", false);
    let unstaged = reviewed(&repo, "unstaged", false);
    assert_eq!(
        context(&repo, staged.clone(), false).unwrap()["text"],
        index
    );
    assert_eq!(
        context(&repo, unstaged.clone(), false).unwrap()["text"],
        work
    );
    assert_eq!(
        context(&repo, reviewed(&repo, "unstaged", true), false).unwrap()["text"],
        work
    );
    let combined = json!({"kind":"working","path":"one.txt","version":unstaged["file"]["version"]});
    assert_eq!(
        context(&repo, combined.clone(), false).unwrap()["text"],
        work
    );
    let mut stale = staged;
    stale["digest"] = json!("incorrect");
    assert!(matches!(
        context(&repo, stale, false),
        Err(GitError::Changed)
    ));
    repo.write("one.txt", "changed!\n");
    assert!(matches!(
        context(&repo, unstaged, false),
        Err(GitError::Changed)
    ));
    assert!(matches!(
        context(&repo, combined, false),
        Err(GitError::Changed)
    ));
}

#[test]
fn saved_context_replays_only_the_selected_stash_or_shelf_patch_in_memory() {
    for shelf in [true, false] {
        let repo = Repo::new(true);
        repo.write("one.txt", &source());
        repo.git(&["commit", "-am", "base"]);
        let saved = source().replace("= 63;", "= 44;").replace("= 161;", "= 1;");
        repo.write("one.txt", &saved);
        save(&repo, &["one.txt"], shelf).unwrap();
        let id = &dispatch(&repo, json!({"action":"saves"})).unwrap()["saves"][0]["id"];
        repo.write("one.txt", "new checkout\n");
        repo.git(&["commit", "-am", "move head"]);
        let target = json!({"kind":"saved","path":"one.txt","id":id});
        assert_eq!(context(&repo, target, false).unwrap()["text"], saved);
        assert!(context(
            &repo,
            json!({"kind":"saved","path":"two.txt","id":id}),
            false
        )
        .is_err());
        assert_eq!(
            fs::read_to_string(repo.0.join("one.txt")).unwrap(),
            "new checkout\n"
        );
        assert!(changes::read(&repo.0).unwrap().files.is_empty());
    }
}
