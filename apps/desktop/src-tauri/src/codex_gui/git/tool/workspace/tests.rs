use super::super::tests::Repo;
use super::*;
use serde_json::{json, Value};
use std::fs;

mod diff_blame;
mod diff_context;
mod save_guards;

fn dispatch(repo: &Repo, input: Value) -> Result<Value> {
    let request = serde_json::from_value(input).expect("test request");
    execute(&repo.0, request).map(|response| serde_json::to_value(response).expect("test response"))
}

fn head(repo: &Repo) -> String {
    changes::head(&repo.0).expect("fixture has an initial commit")
}

fn selected(repo: &Repo, paths: &[&str]) -> Value {
    let files = changes::read(&repo.0)
        .unwrap()
        .files
        .into_iter()
        .filter(|f| paths.contains(&f.path.as_str()))
        .map(|f| json!({"path":f.path,"version":f.version}))
        .collect::<Vec<_>>();
    assert_eq!(files.len(), paths.len());
    Value::Array(files)
}

fn save(repo: &Repo, paths: &[&str], shelf: bool) -> Result<Value> {
    dispatch(
        repo,
        json!({"action":"save","shelve":shelf,"input":{"head":head(repo),
        "name":"Review","files":selected(repo,paths),"includeUntracked":true,"keepIndex":false}}),
    )
}

#[test]
fn shelf_preserves_unselected_files_and_restores_only_selected_paths() {
    let repo = Repo::new(true);
    repo.write("one.txt", "A\n");
    repo.write("two.txt", "B\n");
    repo.git(&["add", "two.txt"]);
    repo.write("新 [1].txt", "new\n");
    save(&repo, &["one.txt", "新 [1].txt"], true).unwrap();
    assert_eq!(output(&repo.0, &["show", ":two.txt"]).unwrap(), "B");
    assert!(!repo.0.join("新 [1].txt").exists());
    let data = dispatch(&repo, json!({"action":"saves"})).unwrap();
    let id = &data["saves"][0]["id"];
    assert!(id.as_str().unwrap().starts_with("shelf:"));
    let files = dispatch(&repo, json!({"action":"savedFiles","id":id})).unwrap();
    assert_eq!(files["files"].as_array().unwrap().len(), 2);
    dispatch(
        &repo,
        json!({"action":"applySave","head":head(&repo),"id":id,
        "paths":["新 [1].txt"],"restoreIndex":false}),
    )
    .unwrap();
    assert_eq!(
        fs::read_to_string(repo.0.join("新 [1].txt")).unwrap(),
        "new\n"
    );
    assert_eq!(fs::read_to_string(repo.0.join("one.txt")).unwrap(), "one\n");
    dispatch(&repo, json!({"action":"shelfEdit","id":id,"name":"Ready"})).unwrap();
    assert_eq!(
        dispatch(&repo, json!({"action":"saves"})).unwrap()["saves"][0]["name"],
        "Ready"
    );
    dispatch(&repo, json!({"action":"shelfEdit","id":id,"name":null})).unwrap();
    assert_eq!(
        dispatch(&repo, json!({"action":"saves"})).unwrap()["saves"],
        json!([])
    );
}

#[test]
fn a_moved_stash_is_read_and_applied_by_its_original_object_id() {
    let repo = Repo::new(true);
    repo.write("one.txt", "chosen\n");
    repo.write("two.txt", "other\n");
    repo.write("new.txt", "extra\n");
    save(&repo, &["one.txt", "new.txt"], false).unwrap();
    assert_eq!(
        fs::read_to_string(repo.0.join("two.txt")).unwrap(),
        "other\n"
    );
    let data = dispatch(&repo, json!({"action":"saves"})).unwrap();
    let id = &data["saves"][0]["id"];
    repo.git(&["stash", "push", "-m", "other"]);
    let diff = dispatch(
        &repo,
        json!({"action":"savedDiff","id":id,"path":"one.txt"}),
    )
    .unwrap();
    assert!(diff["text"].as_str().unwrap().contains("+chosen"));
    dispatch(
        &repo,
        json!({"action":"applySave","head":head(&repo),"id":id,
        "paths":["one.txt"],"restoreIndex":false}),
    )
    .unwrap();
    assert!(!repo.0.join("new.txt").exists());
    assert_eq!(
        fs::read_to_string(repo.0.join("one.txt")).unwrap(),
        "chosen\n"
    );
    assert_eq!(
        output(&repo.0, &["stash", "list"]).unwrap().lines().count(),
        2
    );
}

#[test]
fn patch_preview_and_apply_reject_stale_or_unsafe_changes() {
    let repo = Repo::new(true);
    repo.write("one.txt", "preview\n");
    let exported = dispatch(
        &repo,
        json!({"action":"patch","head":head(&repo),
        "files":selected(&repo,&["one.txt"])}),
    )
    .unwrap();
    let data = &exported["text"];
    repo.write("one.txt", "one\n");
    let preview = dispatch(&repo, json!({"action":"patchCheck","patch":data})).unwrap();
    assert_eq!(preview["paths"], json!(["one.txt"]));
    let apply = json!({"action":"applyPatch","input":{"patch":data,"version":preview["version"]}});
    repo.write("one.txt", "my work\n");
    assert!(dispatch(&repo, apply.clone()).is_err());
    assert_eq!(
        fs::read_to_string(repo.0.join("one.txt")).unwrap(),
        "my work\n"
    );
    repo.write("one.txt", "one\n");
    dispatch(&repo, apply).unwrap();
    assert_eq!(
        fs::read_to_string(repo.0.join("one.txt")).unwrap(),
        "preview\n"
    );
    for path in [".git/config", "../bad", "c:/bad", "a/.git/HEAD"] {
        let unsafe_patch = format!("diff --git a/{path} b/{path}\nnew file mode 100644\n--- /dev/null\n+++ b/{path}\n@@ -0,0 +1 @@\n+bad\n");
        assert!(dispatch(&repo, json!({"action":"patchCheck","patch":unsafe_patch})).is_err());
    }
}

#[test]
fn ignore_rules_are_literal_and_group_versions_reject_concurrent_changes() {
    let repo = Repo::new(true);
    repo.write("example [1].txt", "one");
    repo.write("example 1.txt", "two");
    let file = &selected(&repo, &["example [1].txt"])[0];
    dispatch(&repo, json!({"action":"ignore","file":file,"local":true})).unwrap();
    let files = changes::read(&repo.0).unwrap().files;
    assert_eq!(files.len(), 1);
    assert_eq!(files[0].path, "example 1.txt");
    let state = dispatch(&repo, json!({"action":"groups"})).unwrap();
    let write = json!({"action":"setGroups","version":state["version"],
        "groups":[{"name":"Next","paths":["example 1.txt"]}]});
    let updated = dispatch(&repo, write.clone()).unwrap();
    assert_eq!(updated["groups"][0]["name"], "Next");
    assert!(dispatch(&repo, write).is_err());
}

fn new_checkout(repo: &Repo, branch: &str) -> String {
    dispatch(
        repo,
        json!({"action":"newTree", "branch":branch, "base":head(repo), "existing":false}),
    )
    .unwrap();
    let entries = dispatch(repo, json!({"action":"trees"})).unwrap();
    entries["trees"]
        .as_array()
        .unwrap()
        .iter()
        .find(|tree| tree["branch"] == branch)
        .unwrap()["path"]
        .as_str()
        .unwrap()
        .to_string()
}

#[test]
fn both_worktrees_include_uncommitted_files_and_acceptance_keeps_local_edits() {
    let repo = Repo::new(true);
    let left = new_checkout(&repo, "test/left");
    let right = new_checkout(&repo, "test/right");
    let dir = std::path::Path::new(&right).parent().unwrap();
    fs::write(Path::new(&left).join("one.txt"), "version A\n").unwrap();
    fs::write(Path::new(&right).join("one.txt"), "version B\n").unwrap();
    fs::write(Path::new(&right).join("two.txt"), "other\n").unwrap();
    fs::write(Path::new(&right).join("new [1].txt"), "new\n").unwrap();
    repo.write("two.txt", "preserve\n");
    let pair = json!({"left":left,"right":right});
    let list = dispatch(&repo, json!({"action":"treeFiles","pair":pair})).unwrap();
    let version = &list["version"];
    let items = list["files"].as_array().unwrap();
    assert_eq!(items.len(), 3);
    assert_eq!(
        items.iter().find(|x| x["path"] == "two.txt").unwrap()["safe"],
        false
    );
    let diff = dispatch(
        &repo,
        json!({"action":"treeDiff","pair":pair,
        "path":"one.txt","version":version}),
    )
    .unwrap();
    assert!(diff["text"].as_str().unwrap().contains("-version A"));
    assert!(diff["text"].as_str().unwrap().contains("+version B"));
    let preview = dispatch(
        &repo,
        json!({"action":"acceptPreview","pair":pair,
        "paths":["one.txt"],"version":version}),
    )
    .unwrap();
    assert!(preview["text"].as_str().unwrap().contains("-one"));
    assert!(preview["text"].as_str().unwrap().contains("+version B"));
    assert!(!preview["text"].as_str().unwrap().contains("-version A"));
    let accept = |paths: &[&str]| {
        dispatch(
            &repo,
            json!({"action":"acceptFiles","pair":pair,"paths":paths,"version":version}),
        )
    };
    assert!(accept(&["one.txt", "two.txt"]).is_err());
    assert_eq!(fs::read_to_string(repo.0.join("one.txt")).unwrap(), "one\n");
    accept(&["one.txt", "new [1].txt"]).unwrap();
    assert_eq!(
        fs::read_to_string(repo.0.join("one.txt")).unwrap(),
        "version B\n"
    );
    assert_eq!(
        fs::read_to_string(repo.0.join("two.txt")).unwrap(),
        "preserve\n"
    );
    assert_eq!(
        fs::read_to_string(repo.0.join("new [1].txt")).unwrap(),
        "new\n"
    );
    assert_eq!(output(&repo.0, &["diff", "--cached"]).unwrap(), "");
    let base_pair = json!({"left":"","right":right});
    let before = dispatch(&repo, json!({"action":"treeFiles","pair":base_pair})).unwrap();
    fs::write(Path::new(&right).join("one.txt"), "changed\n").unwrap();
    assert!(dispatch(
        &repo,
        json!({"action":"treeDiff","pair":base_pair,
        "path":"one.txt","version":before["version"]})
    )
    .is_err());
    for path in [&left, &right] {
        repo.git(&["worktree", "remove", "--force", "--", path]);
    }
    fs::remove_dir(dir).unwrap();
}

#[test]
fn worktree_actions_are_confined_and_preserve_dirty_locked_or_active_checkouts() {
    let repo = Repo::new(true);
    let path = new_checkout(&repo, "checkout");
    let manage = |target: &str, action: &str, name: &str| {
        dispatch(
            &repo,
            json!({
                "action":"manageTree","path":target,"operation":action,"name":name,"head":head(&repo)
            }),
        )
    };
    assert!(manage(&repo.0.to_string_lossy(), "remove", "").is_err());
    assert!(manage(&path, "move", "../outside").is_err());
    manage(&path, "lock", "").unwrap();
    assert!(manage(&path, "remove", "").is_err());
    manage(&path, "unlock", "").unwrap();
    manage(&path, "move", "moved").unwrap();
    assert!(manage(&path, "remove", "").is_err());
    let parent = Path::new(&path).parent().unwrap();
    let moved = parent.join("moved");
    let extra = moved.join("local.txt");
    fs::write(&extra, "local\n").unwrap();
    assert!(manage(&moved.to_string_lossy(), "remove", "").is_err());
    assert_eq!(fs::read_to_string(&extra).unwrap(), "local\n");
    fs::remove_file(extra).unwrap();
    let moved_path = moved.to_string_lossy().into_owned();
    repo.git(&[
        "-C",
        &moved_path,
        "update-index",
        "--assume-unchanged",
        "one.txt",
    ]);
    fs::write(moved.join("one.txt"), "hidden").unwrap();
    assert!(manage(&moved_path, "remove", "").is_err());
    assert!(dispatch(
        &repo,
        json!({"action":"treeFiles","pair":{"left":"","right":moved_path}})
    )
    .is_err());
    repo.git(&[
        "-C",
        &moved_path,
        "update-index",
        "--no-assume-unchanged",
        "one.txt",
    ]);
    repo.git(&["-C", &moved_path, "restore", "one.txt"]);
    manage(&moved.to_string_lossy(), "remove", "").unwrap();
    assert!(!moved.exists());
    fs::remove_dir(parent).unwrap();
}

#[test]
fn invalid_requests_and_outdated_selections_never_copy_or_remove_content() {
    let repo = Repo::new(true);
    let valid = head(&repo);
    repo.write("one.txt", "changed\n");
    let choice = selected(&repo, &["one.txt"]);
    repo.write("one.txt", "a different change\n");
    assert!(dispatch(
        &repo,
        json!({"action":"save","input":{"head":valid,"name":"draft",
        "files":choice,"keepIndex":false,"includeUntracked":true},"shelve":true})
    )
    .is_err());
    assert!(dispatch(
        &repo,
        json!({"action":"shelfEdit","id":"shelf:../../config","name":null})
    )
    .is_err());
    assert!(dispatch(
        &repo,
        json!({"action":"treeFiles","pair":{"left":"","right":"../not-a-checkout"}})
    )
    .is_err());
    assert_eq!(
        fs::read_to_string(repo.0.join("one.txt")).unwrap(),
        "a different change\n"
    );
    assert!(
        serde_json::from_value::<Request>(json!({"action":"newTree","base":valid,
        "branch":"work","existing":false,"path":"../unexpected"}))
        .is_err()
    );
}

#[test]
fn a_scoped_stash_never_captures_an_unselected_index_entry() {
    for keep in [false, true] {
        let repo = Repo::new(true);
        repo.write("one.txt", "selected stage\n");
        repo.write("two.txt", "not selected\n");
        repo.git(&["add", "one.txt", "two.txt"]);
        repo.write("two.txt", "outside selection\n");
        repo.write("one.txt", "selected final\n");
        repo.write("new.txt", "extra\n");
        let input = json!({"head":head(&repo),"name":"selected","keepIndex":keep,
            "includeUntracked":true,"files":selected(&repo,&["one.txt","new.txt"])});
        dispatch(&repo, json!({"action":"save","input":input,"shelve":false})).unwrap();
        assert_eq!(
            output(&repo.0, &["show", "stash:one.txt"]).unwrap(),
            "selected final"
        );
        assert_eq!(
            output(&repo.0, &["show", "stash^2:one.txt"]).unwrap(),
            "selected stage"
        );
        assert_eq!(
            output(&repo.0, &["show", "stash^3:new.txt"]).unwrap(),
            "extra"
        );
        for name in ["stash:two.txt", "stash^2:two.txt"] {
            assert_eq!(output(&repo.0, &["show", name]).unwrap(), "two");
        }
        assert_eq!(
            output(&repo.0, &["show", ":two.txt"]).unwrap(),
            "not selected"
        );
        assert_eq!(
            fs::read_to_string(repo.0.join("two.txt")).unwrap(),
            "outside selection\n"
        );
        assert!(!repo.0.join("new.txt").exists());
        let staged = if keep { "selected stage" } else { "one" };
        assert_eq!(output(&repo.0, &["show", ":one.txt"]).unwrap(), staged);
        assert_eq!(
            fs::read_to_string(repo.0.join("one.txt")).unwrap().trim(),
            staged
        );
        let id = output(&repo.0, &["rev-parse", "refs/stash"]).unwrap();
        dispatch(
            &repo,
            json!({"action":"applySave","id":id,"head":head(&repo),
            "restoreIndex":true,"paths":[]}),
        )
        .unwrap();
        assert_eq!(
            output(&repo.0, &["show", ":one.txt"]).unwrap(),
            "selected stage"
        );
        assert_eq!(
            output(&repo.0, &["show", ":two.txt"]).unwrap(),
            "not selected"
        );
        assert_eq!(
            fs::read_to_string(repo.0.join("one.txt")).unwrap(),
            "selected final\n"
        );
        assert_eq!(
            fs::read_to_string(repo.0.join("two.txt")).unwrap(),
            "outside selection\n"
        );
        assert_eq!(
            fs::read_to_string(repo.0.join("new.txt")).unwrap(),
            "extra\n"
        );
    }
}

#[test]
fn git_can_restore_the_generated_stash_in_a_clean_checkout() {
    let repo = Repo::new(true);
    repo.write("one.txt", "stage\n");
    repo.git(&["add", "one.txt"]);
    repo.write("one.txt", "final\n");
    repo.write("extra.txt", "new\n");
    save(&repo, &["one.txt", "extra.txt"], false).unwrap();
    repo.git(&["stash", "apply", "--index", "stash@{0}"]);
    assert_eq!(output(&repo.0, &["show", ":one.txt"]).unwrap(), "stage");
    assert_eq!(
        fs::read_to_string(repo.0.join("one.txt")).unwrap(),
        "final\n"
    );
    assert_eq!(
        fs::read_to_string(repo.0.join("extra.txt")).unwrap(),
        "new\n"
    );
}
