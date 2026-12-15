use super::{platform::Plan, remove, Error};
use std::{fs, os::unix::fs::symlink, path::Path};

fn populate(folder: &Path) {
    fs::create_dir_all(folder).unwrap();
    for index in 0..8 {
        fs::write(folder.join(format!("child-{index}")), [index]).unwrap();
    }
}

fn unchanged(folder: &Path) {
    assert_eq!(fs::read_dir(folder).unwrap().count(), 8);
    for index in 0..8 {
        assert_eq!(
            fs::read(folder.join(format!("child-{index}"))).unwrap(),
            [index]
        );
    }
}

#[test]
fn unblocked_nested_tree_is_removed_without_touching_siblings() {
    let root = tempfile::tempdir().unwrap();
    let source = root.path().join("target");
    populate(&source.join("nested"));
    let sibling = root.path().join("keep");
    populate(&sibling);
    remove(root.path(), &source).unwrap();
    assert!(!source.exists());
    unchanged(&sibling);
}

#[test]
fn rejects_symlinks_even_when_an_ancestor_is_swapped_after_planning() {
    let root = tempfile::tempdir().unwrap();
    let outside = tempfile::tempdir().unwrap();
    let source = root.path().join("target");
    populate(&outside.path().join("nested"));
    populate(&source.join("nested"));
    let plan = Plan::new(root.path(), &source).unwrap();
    fs::rename(&source, root.path().join("moved")).unwrap();
    symlink(outside.path(), &source).unwrap();
    assert!(plan.execute().is_err());
    assert!(remove(root.path(), &source).is_err());
    unchanged(&outside.path().join("nested"));
    unchanged(&root.path().join("moved/nested"));
}

#[test]
fn moving_the_selected_parent_after_preflight_does_not_redirect_the_delete() {
    let root = tempfile::tempdir().unwrap();
    let source = root.path().join("parent/target");
    populate(&source);
    let plan = Plan::new(root.path(), &source).unwrap();
    let moved = root.path().join("moved");
    fs::rename(root.path().join("parent"), &moved).unwrap();
    symlink(&moved, root.path().join("parent")).unwrap();
    assert!(plan.execute().is_err());
    unchanged(&moved.join("target"));
}

#[test]
fn mid_delete_replacement_is_retained_and_only_completed_unlinks_are_reported() {
    let root = tempfile::tempdir().unwrap();
    let source = root.path().join("target");
    populate(&source);
    let plan = Plan::new(root.path(), &source).unwrap();
    let external = root.path().join("keep");
    fs::write(&external, b"keep").unwrap();
    fs::rename(source.join("child-4"), root.path().join("moved")).unwrap();
    symlink(&external, source.join("child-4")).unwrap();
    let error = plan.execute().unwrap_err();
    assert!(matches!(error, Error::PartialDelete { removed: 3 }));
    let details: serde_json::Value = serde_json::from_str(&error.to_string()).unwrap();
    assert_eq!(details["params"]["reason"], "partial");
    assert_eq!(details["params"]["removed"], 3);
    assert_eq!(
        details["code"],
        "client.projectBrowser.unableToCompleteTheActionCheckThatTheFileExists"
    );
    assert!(!error.to_string().contains("child-4"));
    assert!(source.join("child-4").is_symlink());
    assert_eq!(fs::read_dir(source).unwrap().count(), 5);
    assert_eq!(fs::read(&external).unwrap(), b"keep");
}

#[test]
fn new_children_are_never_removed_by_a_late_recursive_delete() {
    let root = tempfile::tempdir().unwrap();
    let source = root.path().join("target");
    populate(&source);
    let plan = Plan::new(root.path(), &source).unwrap();
    fs::write(source.join("new"), b"keep").unwrap();
    assert!(matches!(
        plan.execute(),
        Err(Error::PartialDelete { removed: 8 })
    ));
    assert_eq!(fs::read(source.join("new")).unwrap(), b"keep");
}

#[cfg(target_os = "macos")]
mod macos {
    use super::*;
    use std::{os::macos::fs::MetadataExt, process::Command};

    fn attributes(path: &Path, program: &str, options: &[&str]) {
        assert!(Command::new(program)
            .args(options)
            .arg(path)
            .status()
            .unwrap()
            .success());
    }

    #[test]
    fn finder_lock_on_first_middle_last_nested_or_directory_preserves_the_whole_tree() {
        for entry in [
            "child-0",
            "child-4",
            "child-7",
            "nested/child-3",
            "nested",
            "",
        ] {
            let root = tempfile::tempdir().unwrap();
            let source = root.path().join("target");
            populate(&source);
            populate(&source.join("nested"));
            let locked = if entry.is_empty() {
                source.clone()
            } else {
                source.join(entry)
            };
            attributes(&locked, "/usr/bin/chflags", &["uchg"]);
            let result = remove(root.path(), &source);
            let flags = fs::symlink_metadata(&locked).unwrap().st_flags();
            // Undo only the flag installed on this disposable fixture, after capturing failure and flags.
            attributes(&locked, "/usr/bin/chflags", &["nouchg"]);
            assert_ne!(flags & libc::UF_IMMUTABLE, 0);
            assert!(matches!(result, Err(Error::Locked)), "{entry}: {result:?}");
            let message: serde_json::Value =
                serde_json::from_str(&result.unwrap_err().to_string()).unwrap();
            assert_eq!(message["params"]["reason"], "locked");
            assert_eq!(message["params"]["removed"], 0);
            unchanged(&source.join("nested"));
            fs::remove_dir_all(source.join("nested")).unwrap();
            unchanged(&source);
        }
    }

    #[test]
    fn deny_delete_acl_blocks_the_operation_before_any_unlink() {
        let root = tempfile::tempdir().unwrap();
        let source = root.path().join("target");
        populate(&source);
        let denied = source.join("child-1");
        attributes(&denied, "/bin/chmod", &["+a", "everyone deny delete"]);
        let result = remove(root.path(), &source);
        attributes(&denied, "/bin/chmod", &["-N"]);
        assert!(matches!(result, Err(Error::DeleteDenied)));
        unchanged(&source);
    }

    #[test]
    fn an_inaccessible_subfolder_preserves_the_other_branches() {
        for args in [
            &["0555"][..],
            &["0333"],
            &["+a", "everyone deny delete_child"],
            &["+a", "everyone deny list"],
            &["+a", "everyone deny search"],
        ] {
            let root = tempfile::tempdir().unwrap();
            let source = root.path().join("target");
            let nested = source.join("a");
            let sibling = source.join("z");
            populate(&nested);
            populate(&sibling);
            attributes(&nested, "/bin/chmod", args);
            let result = remove(root.path(), &source);
            attributes(&nested, "/bin/chmod", &["-N"]);
            attributes(&nested, "/bin/chmod", &["0755"]);
            assert!(matches!(result, Err(Error::DeleteDenied)));
            let details: serde_json::Value =
                serde_json::from_str(&result.unwrap_err().to_string()).unwrap();
            assert_eq!(details["params"]["reason"], "denied");
            assert_eq!(details["params"]["removed"], 0);
            unchanged(&nested);
            unchanged(&sibling);
        }
    }
}
