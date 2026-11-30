use super::*;

#[test]
fn searches_nested_paths_case_insensitively_and_returns_folder_references() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    fs::create_dir_all(root.join("service/src/robot")).unwrap();
    fs::write(root.join("service/src/robot/Robot.rs"), "test").unwrap();
    fs::create_dir_all(root.join("node_modules/robot")).unwrap();
    fs::create_dir_all(root.join(".git/robot")).unwrap();
    let result = search(root, "ROBOT", false, None).unwrap();
    let entries = result["entries"].as_array().unwrap();
    assert_eq!(entries.len(), 2);
    assert_eq!(entries[0]["directory"], true);
    assert_eq!(entries[0]["relativePath"], "service/src/robot");
    assert_eq!(entries[1]["relativePath"], "service/src/robot/Robot.rs");
    assert_eq!(
        entries[1]["path"],
        execution_path(
            &root
                .join("service/src/robot/Robot.rs")
                .canonicalize()
                .unwrap()
        )
    );
    assert_eq!(
        search(root, "src\\robot", false, None).unwrap()["entries"],
        result["entries"]
    );
    assert!(search(root, "absent", false, None).unwrap()["entries"]
        .as_array()
        .unwrap()
        .is_empty());
    assert!(search(root, "../", false, None).unwrap()["entries"]
        .as_array()
        .unwrap()
        .is_empty());
}

#[test]
fn bounds_results_and_validates_search_input() {
    let temp = tempfile::tempdir().unwrap();
    for index in 0..MAX_RESULTS + 1 {
        fs::write(temp.path().join(format!("file-{index}.txt")), "").unwrap();
    }
    let result = search(temp.path(), "", true, None).unwrap();
    assert_eq!(result["entries"].as_array().unwrap().len(), MAX_RESULTS);
    assert_eq!(result["truncated"], true);
    assert!(search(Path::new("relative"), "", true, None).is_err());
    assert!(search(temp.path(), "\0", true, None).is_err());
    assert!(search(temp.path(), &"x".repeat(4097), true, None).is_err());
}

#[test]
fn does_not_follow_directory_links_outside_the_project() {
    let temp = tempfile::tempdir().unwrap();
    let outside = tempfile::tempdir().unwrap();
    fs::write(outside.path().join("secret.txt"), "private").unwrap();
    let link = temp.path().join("external");
    link_directory(outside.path(), &link);
    assert!(
        search(temp.path(), "secret", true, None).unwrap()["entries"]
            .as_array()
            .unwrap()
            .is_empty()
    );
}

fn link_directory(target: &Path, link: &Path) {
    #[cfg(unix)]
    std::os::unix::fs::symlink(target, link).unwrap();
    #[cfg(windows)]
    {
        // Junctions do not require the developer-mode privilege needed for Windows symlinks.
        let status = std::process::Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .arg(link)
            .arg(target)
            .output()
            .unwrap();
        assert!(status.status.success());
    }
}

#[test]
fn continuation_does_not_follow_a_queued_folder_replaced_with_a_junction() {
    let temp = tempfile::tempdir().unwrap();
    let outside = tempfile::tempdir().unwrap();
    let root = temp.path().canonicalize().unwrap();
    let folder = root.join("folder");
    fs::create_dir(&folder).unwrap();
    fs::write(outside.path().join("secret.txt"), "private").unwrap();
    let mut state = SearchState::new(root.clone(), true);
    state.scan(&root, "secret", 1);
    assert_eq!(state.pending.len(), 1);
    fs::remove_dir(&folder).unwrap();
    link_directory(outside.path(), &folder);
    let cursor = sessions::store(root.clone(), "secret".into(), state, None).unwrap();
    let result = search(&root, "secret", true, Some(&cursor)).unwrap();
    assert!(result["entries"].as_array().unwrap().is_empty());
    assert_eq!(result["truncated"], true);
    assert!(result.get("searchCursor").is_none());
}

#[test]
fn browser_search_includes_hidden_dependency_and_generated_folders() {
    let temp = tempfile::tempdir().unwrap();
    for directory in [".git", "node_modules", "target", "dist", "nested/子目录"] {
        let path = temp.path().join(directory);
        fs::create_dir_all(&path).unwrap();
        fs::write(path.join("needle.txt"), "match").unwrap();
    }
    let result = search(temp.path(), "NEEDLE", true, None).unwrap();
    assert_eq!(result["entries"].as_array().unwrap().len(), 5);
    assert_eq!(result["truncated"], false);
    assert_eq!(
        search(temp.path(), "node_modules", true, None).unwrap()["entries"][0]["directory"],
        true
    );
    assert_eq!(
        search(temp.path(), "子目录/needle", true, None).unwrap()["entries"][0]["relativePath"],
        "nested/子目录/needle.txt"
    );
    assert_eq!(
        search(temp.path(), "needle", false, None).unwrap()["entries"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
}

#[test]
fn browser_search_continues_after_reference_scan_budgets_are_exhausted() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().canonicalize().unwrap();
    let relative = "apps/desktop/src-tauri/target/release/bundle/msi/Remote AI_2.4.5_x64_en-US.msi";
    let installer = root.join(relative);
    fs::create_dir_all(installer.parent().unwrap()).unwrap();
    fs::write(installer, "new build").unwrap();
    for all_directories in [false, true] {
        let mut state = SearchState::new(root.clone(), all_directories);
        state.pending = VecDeque::from([(root.clone(), MAX_DEPTH)]);
        let mut pages = 0;
        while state.has_pending() {
            state.scan(&root, "remote ai_2.4.5_x64_en-us.msi", 1);
            pages += 1;
            assert!(pages < 100);
        }
        if all_directories {
            assert_eq!(state.matches.len(), 1);
            assert_eq!(state.matches[0].relative_path, relative);
            assert!(!state.truncated);
            assert!(pages > 1);
        } else {
            assert!(state.matches.is_empty());
            assert!(state.truncated);
        }
    }
}

#[test]
fn continuation_resumes_inside_a_directory_and_is_bound_to_the_project_and_query() {
    let temp = tempfile::tempdir().unwrap();
    let other = tempfile::tempdir().unwrap();
    let root = temp.path().canonicalize().unwrap();
    for name in ["one.msi", "two.msi", "three.msi"] {
        fs::write(root.join(name), "").unwrap();
    }
    let mut state = SearchState::new(root.clone(), true);
    state.scan(&root, ".msi", 1);
    assert_eq!(state.matches.len(), 1);
    let cursor = sessions::store(root.clone(), ".msi".into(), state, None).unwrap();
    assert!(search(other.path(), ".msi", true, Some(&cursor)).is_err());
    assert!(search(&root, "other", true, Some(&cursor)).is_err());
    assert!(search(&root, ".msi", false, Some(&cursor)).is_err());
    let result = search(&root, ".msi", true, Some(&cursor)).unwrap();
    assert_eq!(result["entries"].as_array().unwrap().len(), 3);
    assert_eq!(result["truncated"], false);
    assert!(result.get("searchCursor").is_none());
    assert!(search(&root, ".msi", true, Some(&cursor)).is_err());
}

#[test]
fn browser_search_discovers_new_builds_without_a_cached_file_index() {
    let temp = tempfile::tempdir().unwrap();
    let query = "Remote AI_2.4.5_x64_en-US.msi";
    assert!(search(temp.path(), query, true, None).unwrap()["entries"]
        .as_array()
        .unwrap()
        .is_empty());
    let directory = temp.path().join("target/release/bundle/msi");
    fs::create_dir_all(&directory).unwrap();
    fs::write(directory.join(query), "new build").unwrap();
    let result = search(temp.path(), query, true, None).unwrap();
    assert_eq!(result["entries"][0]["name"], query);
    assert_eq!(result["truncated"], false);
}
