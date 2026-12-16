use super::*;
use std::io::Read;

fn run(root: &Path, path: &str, action: Action) -> Result<Change> {
    perform(Request {
        cwd: execution_path(root),
        path: path.into(),
        action,
    })
}

#[test]
fn single_file_paste_preserves_bytes_and_chooses_unused_names() {
    let project = tempfile::tempdir().unwrap();
    let root = project.path();
    fs::create_dir(root.join("other")).unwrap();
    let samples: [(&str, &[u8]); 4] = [
        ("a.txt", b"alpha\r\nbeta\n"),
        ("empty.txt", b""),
        ("中文 😀.md", "# 示例\n".as_bytes()),
        ("icon.png", include_bytes!("../../../icons/32x32.png")),
    ];
    for (name, bytes) in samples {
        fs::write(root.join(name), bytes).unwrap();
        for directory in [".", "other"] {
            let copy = || {
                run(
                    root,
                    name,
                    Action::Copy {
                        directory: directory.into(),
                    },
                )
                .unwrap()
            };
            let first = copy();
            assert!(!first.directory);
            let (stem, extension) = name.rsplit_once('.').unwrap();
            let expected = if directory == "." {
                format!("{stem} (copy).{extension}")
            } else {
                name.to_owned()
            };
            assert!(Path::new(&first.path).ends_with(expected));
            assert_eq!(fs::read(&first.path).unwrap(), bytes);
            fs::write(&first.path, b"keep").unwrap();
            let second = copy();
            let suffix = if directory == "." {
                " (copy 2)"
            } else {
                " (copy)"
            };
            assert!(second
                .path
                .ends_with(&format!("{stem}{suffix}.{extension}")));
            assert_eq!(fs::read(second.path).unwrap(), bytes);
            assert_eq!(fs::read(first.path).unwrap(), b"keep");
            assert_eq!(fs::read(root.join(name)).unwrap(), bytes);
        }
    }
    assert_eq!(fs::read_dir(root).unwrap().count(), 13);
    assert_eq!(fs::read_dir(root.join("other")).unwrap().count(), 8);
}

#[test]
fn failed_paste_cleans_staging_and_preserves_the_existing_destination() {
    let root = tempfile::tempdir().unwrap();
    // Match the canonical paths passed by perform() so the copy reaches the destination check.
    let canonical = root.path().canonicalize().unwrap();
    let source = canonical.join("original");
    let destination = canonical.join("taken");
    fs::write(&destination, b"keep").unwrap();
    fs::write(&source, b"new").unwrap();
    assert!(matches!(
        tree::copy(&source, &destination),
        Err(Error::Exists)
    ));
    assert_eq!(fs::read(&destination).unwrap(), b"keep");
    assert_eq!(fs::read(source).unwrap(), b"new");
    assert_eq!(fs::read_dir(root.path()).unwrap().count(), 2);
}

#[cfg(target_os = "macos")]
#[test]
fn copy_refuses_to_create_a_staging_directory_that_cannot_be_cleaned_up() {
    use std::process::Command;

    let root = tempfile::tempdir().unwrap();
    let source = root.path().join("note.txt");
    let target = root.path().join("copies");
    fs::create_dir(&target).unwrap();
    fs::write(&source, b"keep").unwrap();
    let chmod = |args: &[&str]| {
        assert!(Command::new("/bin/chmod")
            .args(args)
            .arg(&target)
            .status()
            .unwrap()
            .success());
    };
    let destination = target.join("note.txt");
    for acl in [
        "everyone deny delete_child",
        "everyone deny delete,directory_inherit,only_inherit",
        "everyone deny delete_child,directory_inherit,only_inherit",
    ] {
        chmod(&["+a", acl]);
        let result = tree::copy(&source, &destination);
        chmod(&["-N"]);
        assert!(matches!(result, Err(Error::Operation)));
        assert_eq!(fs::read_dir(&target).unwrap().count(), 0);
        assert_eq!(fs::read(&source).unwrap(), b"keep");
    }
    tree::copy(&source, &destination).unwrap();
    assert_eq!(fs::read(destination).unwrap(), b"keep");
    assert_eq!(fs::read_dir(&target).unwrap().count(), 1);
}

#[cfg(target_os = "macos")]
#[test]
fn locked_sources_never_leave_an_undeletable_clone_in_staging() {
    use std::{os::macos::fs::MetadataExt, process::Command};

    let project = tempfile::tempdir().unwrap();
    let root = project.path();
    let destination = root.join("copies");
    let file = root.join("folder/b.txt");
    fs::create_dir(root.join("folder")).unwrap();
    fs::create_dir(&destination).unwrap();
    fs::write(root.join("folder/a.txt"), b"first").unwrap();
    fs::write(&file, b"locked").unwrap();
    let set_flag = |flag| {
        assert!(Command::new("/usr/bin/chflags")
            .arg(flag)
            .arg(&file)
            .status()
            .unwrap()
            .success());
    };
    let paste = |source| {
        run(
            root,
            source,
            Action::Copy {
                directory: "copies".into(),
            },
        )
    };
    for (set, restore, bit) in [
        ("uchg", "nouchg", libc::UF_IMMUTABLE),
        ("uappnd", "nouappnd", libc::UF_APPEND),
    ] {
        set_flag(set);
        let single = paste("folder/b.txt");
        let nested = paste("folder");
        let flags = fs::symlink_metadata(&file).unwrap().st_flags();
        set_flag(restore);
        assert_ne!(flags & bit, 0);
        assert!(matches!(single, Err(Error::Operation)));
        assert!(matches!(nested, Err(Error::Operation)));
        assert_eq!(fs::read(&file).unwrap(), b"locked");
        assert_eq!(fs::read_dir(&destination).unwrap().count(), 0);
    }
    let mut permissions = fs::metadata(&file).unwrap().permissions();
    permissions.set_readonly(true);
    fs::set_permissions(&file, permissions).unwrap();
    assert_eq!(
        fs::read(paste("folder/b.txt").unwrap().path).unwrap(),
        b"locked"
    );
}

#[test]
fn creates_copies_moves_renames_and_deletes_complete_folders() {
    let root = tempfile::tempdir().unwrap();
    run(
        root.path(),
        ".",
        Action::CreateFolder {
            name: "中文 folder".into(),
        },
    )
    .unwrap();
    run(
        root.path(),
        "中文 folder",
        Action::CreateFile {
            name: "hello.txt".into(),
        },
    )
    .unwrap();
    fs::write(root.path().join("中文 folder/hello.txt"), "hello").unwrap();
    let copy = run(
        root.path(),
        "中文 folder",
        Action::Copy {
            directory: ".".into(),
        },
    )
    .unwrap();
    assert_eq!(
        fs::read_to_string(Path::new(&copy.path).join("hello.txt")).unwrap(),
        "hello"
    );
    assert!(copy.path.ends_with("中文 folder (copy)"));
    run(
        root.path(),
        ".",
        Action::CreateFolder {
            name: "destination".into(),
        },
    )
    .unwrap();
    run(
        root.path(),
        "中文 folder",
        Action::Move {
            directory: "destination".into(),
        },
    )
    .unwrap();
    assert!(!root.path().join("中文 folder").exists());
    run(
        root.path(),
        "destination/中文 folder",
        Action::Rename {
            name: "renamed".into(),
        },
    )
    .unwrap();
    assert!(root.path().join("destination/renamed/hello.txt").is_file());
    run(root.path(), "destination", Action::Delete).unwrap();
    assert!(!root.path().join("destination").exists());
    assert!(Path::new(&copy.path).join("hello.txt").exists());
}

#[test]
fn refuses_overwrites_root_mutations_and_recursive_destinations() {
    let root = tempfile::tempdir().unwrap();
    fs::create_dir_all(root.path().join("one/child")).unwrap();
    fs::write(root.path().join("keep"), "original").unwrap();
    for action in [
        Action::CreateFile {
            name: "keep".into(),
        },
        Action::CreateFolder {
            name: "keep".into(),
        },
        Action::Rename {
            name: "other".into(),
        },
        Action::Delete,
        Action::Move {
            directory: "one".into(),
        },
    ] {
        assert!(run(root.path(), ".", action).is_err());
    }
    assert!(run(
        root.path(),
        "one",
        Action::Rename {
            name: "keep".into()
        }
    )
    .is_err());
    for action in [
        Action::Copy {
            directory: "one/child".into(),
        },
        Action::Move {
            directory: "one".into(),
        },
    ] {
        assert!(matches!(
            run(root.path(), "one", action),
            Err(Error::Descendant)
        ));
    }
    assert_eq!(
        fs::read_to_string(root.path().join("keep")).unwrap(),
        "original"
    );
}

#[test]
fn rejects_traversal_external_sources_and_invalid_names() {
    let root = tempfile::tempdir().unwrap();
    let outside = tempfile::tempdir().unwrap();
    fs::write(outside.path().join("secret"), "keep").unwrap();
    assert!(run(root.path(), "..", Action::Delete).is_err());
    assert!(run(
        root.path(),
        &execution_path(&outside.path().join("secret")),
        Action::Delete
    )
    .is_err());
    for name in [
        "",
        ".",
        "..",
        "../outside",
        "nested/name",
        "a\\b",
        "NUL.txt",
        "a:",
        "a.",
        "a\nb",
    ] {
        assert!(
            run(root.path(), ".", Action::CreateFile { name: name.into() }).is_err(),
            "{name}"
        );
    }
    assert_eq!(
        fs::read_to_string(outside.path().join("secret")).unwrap(),
        "keep"
    );
}

#[test]
fn zipped_folder_contains_unicode_binary_and_empty_directories_without_a_project_artifact() {
    let root = tempfile::tempdir().unwrap();
    fs::create_dir_all(root.path().join("folder/empty")).unwrap();
    fs::write(root.path().join("folder/中文.bin"), [0, 255, 1, 2]).unwrap();
    let canonical = root.path().canonicalize().unwrap();
    let (file, name) = archive(&canonical, "folder", 4096).unwrap();
    assert_eq!(name, "folder.zip");
    let mut zip = zip::ZipArchive::new(file).unwrap();
    assert!(zip.by_name("folder/empty/").unwrap().is_dir());
    let mut bytes = Vec::new();
    zip.by_name("folder/中文.bin")
        .unwrap()
        .read_to_end(&mut bytes)
        .unwrap();
    assert_eq!(bytes, [0, 255, 1, 2]);
    assert_eq!(fs::read_dir(root.path()).unwrap().count(), 1);
    assert!(matches!(
        archive(&canonical, "folder", 3),
        Err(Error::TooLarge)
    ));
}

#[test]
fn deserializes_only_supported_actions() {
    let request: Request = serde_json::from_value(serde_json::json!({
        "cwd": "C:/project", "path": "folder", "action": "rename", "name": "renamed"
    }))
    .unwrap();
    assert!(matches!(request.action, Action::Rename { .. }));
    assert!(serde_json::from_value::<Request>(serde_json::json!({
        "cwd": "C:/project", "path": "folder", "action": "execute", "command": "anything"
    }))
    .is_err());
}

#[cfg(unix)]
#[test]
fn rejects_archive_names_that_become_traversal_on_windows() {
    let root = tempfile::tempdir().unwrap();
    fs::create_dir(root.path().join("folder")).unwrap();
    fs::write(root.path().join(r"folder/..\..\escape"), "contents").unwrap();
    assert!(matches!(
        archive(&root.path().canonicalize().unwrap(), "folder", 4096),
        Err(Error::Name)
    ));
}

#[cfg(unix)]
#[test]
fn delete_never_follows_a_directory_link_even_with_a_trailing_separator() {
    let root = tempfile::tempdir().unwrap();
    let folder = root.path().join("folder");
    fs::create_dir(&folder).unwrap();
    fs::write(folder.join("contents"), b"keep").unwrap();
    std::os::unix::fs::symlink(&folder, root.path().join("alias")).unwrap();
    for path in ["alias", "alias/", "alias/.", "alias/./", "alias/contents"] {
        assert!(matches!(
            run(root.path(), path, Action::Delete),
            Err(Error::Link)
        ));
        assert_eq!(fs::read(folder.join("contents")).unwrap(), b"keep");
        assert!(root.path().join("alias").is_symlink());
    }
}

#[cfg(unix)]
#[test]
fn copy_failure_after_the_first_file_removes_the_entire_staging_folder() {
    let root = tempfile::tempdir().unwrap();
    let folder = root.path().join("folder");
    fs::create_dir(&folder).unwrap();
    fs::write(folder.join("a.txt"), b"first").unwrap();
    // Project paths with a colon are rejected even on filesystems that accept them.
    fs::write(folder.join("bad:name"), b"last").unwrap();
    assert!(matches!(
        run(
            root.path(),
            "folder",
            Action::Copy {
                directory: ".".into()
            }
        ),
        Err(Error::Path)
    ));
    assert_eq!(fs::read_dir(root.path()).unwrap().count(), 1);
    assert_eq!(fs::read(folder.join("a.txt")).unwrap(), b"first");
    assert_eq!(fs::read(folder.join("bad:name")).unwrap(), b"last");
}

#[cfg(unix)]
#[test]
fn rejects_symlinks_in_recursive_copy_delete_and_archive() {
    let root = tempfile::tempdir().unwrap();
    let outside = tempfile::tempdir().unwrap();
    fs::create_dir(root.path().join("folder")).unwrap();
    fs::write(outside.path().join("secret"), "keep").unwrap();
    std::os::unix::fs::symlink(outside.path(), root.path().join("folder/link")).unwrap();
    assert!(run(
        root.path(),
        "folder",
        Action::Copy {
            directory: ".".into()
        }
    )
    .is_err());
    assert!(run(root.path(), "folder", Action::Delete).is_err());
    assert!(archive(&root.path().canonicalize().unwrap(), "folder", 4096).is_err());
    assert_eq!(
        fs::read_to_string(outside.path().join("secret")).unwrap(),
        "keep"
    );
}
