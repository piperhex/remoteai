use super::{
    changes, dispatch, file_actions, fs, head, json, output, save, selected, Repo, Result, Value,
};

fn restore(repo: &Repo, index: bool) -> Result<Value> {
    let id = output(&repo.0, &["rev-parse", "refs/stash"])?;
    dispatch(
        repo,
        json!({"action":"applySave","head":head(repo),"id":id,"restoreIndex":index,"paths":[]}),
    )
}

fn index(repo: &Repo) -> String {
    output(&repo.0, &["ls-files", "--stage"]).unwrap()
}

#[test]
fn keep_index_restores_staged_content_after_a_same_size_edit_in_one_timestamp_tick() {
    let repo = Repo::new(true);
    // Model a filesystem where Git cannot distinguish the two writes by stat alone.
    repo.git(&["config", "core.trustctime", "false"]);
    let stamp = std::time::UNIX_EPOCH + std::time::Duration::from_secs(1_700_000_000);
    let set_stamp = |path: &str| {
        fs::OpenOptions::new()
            .write(true)
            .open(repo.0.join(path))
            .unwrap()
            .set_modified(stamp)
            .unwrap();
    };
    repo.write("one.txt", "stage\n");
    set_stamp("one.txt");
    repo.git(&["add", "one.txt"]);
    set_stamp(".git/index");
    repo.write("one.txt", "final\n");
    set_stamp("one.txt");
    assert_eq!(changes::read(&repo.0).unwrap().files[0].status, "MM");

    let input = json!({"head":head(&repo),"name":"selected","keepIndex":true,
        "includeUntracked":false,"files":selected(&repo,&["one.txt"])});
    dispatch(&repo, json!({"action":"save","input":input,"shelve":false})).unwrap();
    assert_eq!(
        output(&repo.0, &["show", "stash:one.txt"]).unwrap(),
        "final"
    );
    assert_eq!(output(&repo.0, &["show", ":one.txt"]).unwrap(), "stage");
    assert_eq!(
        fs::read_to_string(repo.0.join("one.txt")).unwrap(),
        "stage\n"
    );
}

#[test]
fn ignored_content_left_after_a_staged_removal_is_never_cleaned_up() {
    for renamed in [false, true] {
        let repo = Repo::new(true);
        let target = if renamed {
            repo.git(&["mv", "one.txt", "moved.txt"]);
            "moved.txt"
        } else {
            repo.git(&["rm", "--cached", "one.txt"]);
            "one.txt"
        };
        repo.write(".git/info/exclude", "/one.txt\n");
        repo.write("one.txt", "only copy\n");
        repo.write("two.txt", "other selection\n");
        let files = ["two.txt", target];
        let before = index(&repo);
        assert_eq!(changes::read(&repo.0).unwrap().files.len(), 2);
        for shelf in [false, true] {
            assert!(save(&repo, &files, shelf).is_err());
        }
        let request: Vec<super::SelectedFile> =
            serde_json::from_value(selected(&repo, &files)).unwrap();
        assert!(file_actions::execute(
            &repo.0,
            Some(&head(&repo)),
            file_actions::Action::Rollback,
            &request,
        )
        .is_err());
        assert_eq!(index(&repo), before);
        assert_eq!(
            fs::read_to_string(repo.0.join("one.txt")).unwrap(),
            "only copy\n"
        );
        assert_eq!(
            fs::read_to_string(repo.0.join("two.txt")).unwrap(),
            "other selection\n"
        );
        assert_eq!(
            dispatch(&repo, json!({"action":"saves"})).unwrap()["saves"],
            json!([])
        );
    }
}

#[test]
fn staged_deletions_and_renames_with_absent_sources_still_round_trip() {
    let repo = Repo::new(true);
    repo.git(&["mv", "one.txt", "moved.txt"]);
    repo.git(&["rm", "two.txt"]);
    let before = index(&repo);
    save(&repo, &["moved.txt", "two.txt"], false).unwrap();
    assert!(changes::read(&repo.0).unwrap().files.is_empty());
    restore(&repo, true).unwrap();
    assert_eq!(index(&repo), before);
    assert_eq!(
        fs::read_to_string(repo.0.join("moved.txt")).unwrap(),
        "one\n"
    );
    assert!(!repo.0.join("one.txt").exists() && !repo.0.join("two.txt").exists());
}

#[test]
fn stash_application_never_replaces_an_ignored_file_on_a_clean_checkout() {
    let repo = Repo::new(true);
    repo.write("new.txt", "incoming\n");
    repo.git(&["add", "new.txt"]);
    save(&repo, &["new.txt"], false).unwrap();
    repo.write(".git/info/exclude", "/new.txt\n");
    repo.write("new.txt", "local\n");
    assert!(changes::read(&repo.0).unwrap().files.is_empty());
    let before = index(&repo);
    for restore_index in [false, true] {
        assert!(restore(&repo, restore_index).is_err());
        assert_eq!(
            fs::read_to_string(repo.0.join("new.txt")).unwrap(),
            "local\n"
        );
        assert_eq!(index(&repo), before);
    }
    assert_eq!(
        output(&repo.0, &["show", "stash:new.txt"]).unwrap(),
        "incoming"
    );
}

#[test]
fn stash_restore_does_not_recursively_remove_index_only_descendants() {
    let repo = Repo::new(true);
    repo.write("p", "saved file\n");
    repo.git(&["add", "p"]);
    save(&repo, &["p"], false).unwrap();
    fs::create_dir(repo.0.join("p")).unwrap();
    repo.write("p/local.txt", "index only\n");
    repo.git(&["add", "p/local.txt"]);
    fs::remove_file(repo.0.join("p/local.txt")).unwrap();
    fs::remove_dir(repo.0.join("p")).unwrap();
    let before = index(&repo);
    assert!(restore(&repo, true).is_err());
    assert_eq!(index(&repo), before);
    assert_eq!(
        output(&repo.0, &["show", ":p/local.txt"]).unwrap(),
        "index only"
    );
    assert!(!repo.0.join("p").exists());
}

#[test]
fn patch_preview_rechecks_the_bytes_even_with_identical_size_and_mtime() {
    let repo = Repo::new(true);
    let path = repo.0.join("one.txt");
    repo.write("one.txt", "one\nanchor\nlocal\n");
    let stamp = path.metadata().unwrap().modified().unwrap();
    let data = "diff --git a/one.txt b/one.txt\n--- a/one.txt\n+++ b/one.txt\n@@ -1,2 +1,2 @@\n-one\n+two\n anchor\n";
    let preview = dispatch(&repo, json!({"action":"patchCheck","patch":data})).unwrap();
    repo.write("one.txt", "one\nanchor\nother\n");
    fs::OpenOptions::new()
        .write(true)
        .open(&path)
        .unwrap()
        .set_modified(stamp)
        .unwrap();
    assert!(dispatch(&repo, json!({"action":"patchCheck","patch":data})).is_ok());
    let request =
        json!({"action":"applyPatch","input":{"patch":data,"version":preview["version"]}});
    assert!(dispatch(&repo, request).is_err());
    assert_eq!(fs::read_to_string(path).unwrap(), "one\nanchor\nother\n");
}
