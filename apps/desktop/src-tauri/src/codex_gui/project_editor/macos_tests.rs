//! Real, isolated macOS filesystem checks. No project or account data is used.
use super::*;
use rustix::fs::{fgetxattr, fsetxattr, XattrFlags};
use serde_json::json;
use std::{
    os::{macos::fs::MetadataExt, unix::fs::PermissionsExt},
    process::Command,
    sync::atomic::AtomicBool,
    time::{Duration, UNIX_EPOCH},
};

const TAGS: &str = "com.apple.metadata:_kMDItemUserTags";
const EXTRA: &str = "org.remoteai.project-browser-test";
const FORK: &str = "com.apple.ResourceFork";
const ORIGINAL: &[u8] = b"original\r\n";
const CUSTOM: &[u8] = b"\x00test\xff";

// Binary property list containing the Finder tag "QA-资料" and its color.
fn tags() -> Vec<u8> {
    STANDARD
        .decode("YnBsaXN0MDChAWcAUQBBAC2NRGWZAAoANggKAAAAAAAAAQEAAAAAAAAAAgAAAAAAAAAAAAAAAAAAABk=")
        .unwrap()
}

fn fork() -> Vec<u8> {
    (0..=255).cycle().take(4096).collect()
}

fn command(program: &str, args: &[&str], path: &Path) -> String {
    let output = Command::new(program).args(args).arg(path).output().unwrap();
    assert!(output.status.success(), "{:?}", output.stderr);
    String::from_utf8(output.stdout).unwrap()
}

fn mark(path: &Path, mode: u32) -> fs::Metadata {
    let file = File::open(path).unwrap();
    fs::set_permissions(path, fs::Permissions::from_mode(mode)).unwrap();
    fsetxattr(&file, TAGS, &tags(), XattrFlags::empty()).unwrap();
    fsetxattr(&file, EXTRA, CUSTOM, XattrFlags::empty()).unwrap();
    fsetxattr(&file, FORK, &fork(), XattrFlags::empty()).unwrap();
    command("/usr/bin/chflags", &["hidden,nodump"], path);
    command("/bin/chmod", &["+a", "everyone allow readattr"], path);
    file.set_modified(UNIX_EPOCH + Duration::from_secs(1_600_000_000))
        .unwrap();
    file.metadata().unwrap()
}

fn verify(path: &Path, before: &fs::Metadata, replaced: bool, resource: &[u8]) {
    let file = File::open(path).unwrap();
    let after = file.metadata().unwrap();
    assert_eq!(before.st_ino() != after.st_ino(), replaced);
    assert_eq!(
        before.modified().unwrap() != after.modified().unwrap(),
        replaced
    );
    assert_eq!(after.st_mode(), before.st_mode());
    assert_eq!(after.st_uid(), before.st_uid());
    assert_eq!(after.st_gid(), before.st_gid());
    assert_eq!(after.st_flags(), before.st_flags());
    let acl = command("/bin/ls", &["-lde"], path);
    // A sandbox without directory service access prints the well-known everyone UUID.
    assert!(
        acl.contains("everyone allow readattr")
            || acl.contains("ABCDEFAB-CDEF-ABCD-EFAB-CDEF0000000C allow readattr"),
        "{acl}"
    );
    assert_eq!(fs::read(path.join("..namedfork/rsrc")).unwrap(), resource);
    for (name, expected) in [(EXTRA, CUSTOM), (TAGS, tags().as_slice()), (FORK, resource)] {
        let mut bytes = vec![0; expected.len()];
        assert_eq!(fgetxattr(&file, name, &mut bytes).unwrap(), expected.len());
        assert_eq!(bytes, expected);
    }
    assert_eq!(fs::read_dir(path.parent().unwrap()).unwrap().count(), 1);
}

fn target(path: &Path) -> Target {
    Target {
        cwd: execution_path(path.parent().unwrap()),
        path: execution_path(path),
        chunk: None,
        window: None,
    }
}

fn text_save(path: &Path, text: &str) -> Save {
    Save {
        target: target(path),
        text: Some(text.to_owned()),
        revision: revision(ORIGINAL),
        upload: None,
    }
}

#[test]
fn inline_and_identical_saves_preserve_forks_tags_flags_permissions_and_acl() {
    for (name, mode, text) in [
        ("note.md", 0o640, "新内容\r\n"),
        ("run.sh", 0o750, "original\r\n"),
    ] {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join(name);
        fs::write(&path, ORIGINAL).unwrap();
        let before = mark(&path, mode);
        let saved = save(text_save(&path, text)).unwrap();
        assert_eq!(saved.revision, revision(text.as_bytes()));
        assert_eq!(fs::read(&path).unwrap(), text.as_bytes());
        verify(&path, &before, true, &fork());
    }
}

#[test]
fn a_new_external_resource_fork_is_preserved_even_across_multiple_read_chunks() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("note.md");
    fs::write(&path, ORIGINAL).unwrap();
    let before = mark(&path, 0o640);
    let request = text_save(&path, "new");
    let resource = vec![0x8a; 131_073];
    fsetxattr(
        File::open(&path).unwrap(),
        FORK,
        &resource,
        XattrFlags::empty(),
    )
    .unwrap();
    save(request).unwrap();
    assert_eq!(fs::read(&path).unwrap(), b"new");
    verify(&path, &before, true, &resource);
}

#[test]
fn page_save_preserves_metadata_and_the_unedited_tail() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("large.txt");
    let bytes = vec![b'x'; INLINE_BYTES + 17];
    fs::write(&path, &bytes).unwrap();
    let before = mark(&path, 0o640);
    let token = uuid::Uuid::new_v4().to_string();
    let mut target = target(&path);
    target.window = Some(serde_json::from_value(json!({"token":token, "open":true})).unwrap());
    let doc = windows::read(target.clone()).unwrap().data;
    let end = doc["window"]["end"].as_u64().unwrap() as usize;
    target.window = Some(serde_json::from_value(doc["window"].clone()).unwrap());
    windows::save(Save {
        target: target.clone(),
        text: Some("page".into()),
        revision: revision(&bytes),
        upload: None,
    })
    .unwrap();
    assert_eq!(
        fs::read(&path).unwrap(),
        [b"page".as_slice(), &bytes[end..]].concat()
    );
    verify(&path, &before, true, &fork());
    target.window = Some(serde_json::from_value(json!({"token":token, "cancel":true})).unwrap());
    windows::read(target).unwrap();
}

#[test]
fn upload_keeps_the_original_until_finish_and_preserves_metadata() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("chunks.txt");
    fs::write(&path, ORIGINAL).unwrap();
    let before = mark(&path, 0o640);
    let token = uuid::Uuid::new_v4().to_string();
    for (offset, bytes) in [(0, b"ab"), (2, b"cd")] {
        let mut request = text_save(&path, "");
        request.text = None;
        request.upload = Some(serde_json::from_value(json!({
            "token":token, "offset":offset, "size":4, "data":STANDARD.encode(bytes), "finish": offset == 2
        })).unwrap());
        transfer::write(request).unwrap();
        if offset == 0 {
            assert_eq!(fs::read(&path).unwrap(), ORIGINAL);
            assert_eq!(fs::metadata(&path).unwrap().st_ino(), before.st_ino());
        }
    }
    assert_eq!(fs::read(&path).unwrap(), b"abcd");
    verify(&path, &before, true, &fork());
}

#[test]
fn workbook_save_preserves_metadata_and_formula() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("区域销售.xlsx");
    let fixture = Path::new(env!("CARGO_MANIFEST_DIR"))
        .ancestors()
        .map(|dir| dir.join("apps/desktop/e2e/fixtures/regional-sales.xlsx"))
        .find(|file| file.is_file())
        .unwrap();
    fs::write(&path, fs::read(fixture).unwrap()).unwrap();
    let before = mark(&path, 0o640);
    let document = workbook::read(&target(&path), false).unwrap().data;
    let patch = serde_json::from_value(json!({
        "cwd":execution_path(root.path()), "path":execution_path(&path), "revision":document["revision"],
        "edits":[{"sheet":0, "address":"B2", "kind":"number", "value":"264"}]
    })).unwrap();
    workbook::save(patch).unwrap();
    let saved = workbook::read(&target(&path), false).unwrap().data;
    let cells = &saved["sheets"][0]["cells"];
    assert_eq!(cells["B2"]["value"], "264");
    assert!(cells["D2"]["formula"].is_string());
    assert_eq!(
        cells["D2"]["formula"],
        document["sheets"][0]["cells"]["D2"]["formula"]
    );
    verify(&path, &before, true, &fork());
}

#[test]
fn denied_writes_conflicts_and_cancelled_replacements_leave_the_inode_and_metadata_intact() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("protected.md");
    fs::write(&path, ORIGINAL).unwrap();
    let before = mark(&path, 0o640);
    let mut conflict = text_save(&path, "stale");
    conflict.revision = revision(b"previous");
    assert!(matches!(save(conflict), Err(GuiError::ProjectFileConflict)));
    verify(&path, &before, false, &fork());
    let mut staged = tempfile::NamedTempFile::new_in(root.path()).unwrap();
    staged.write_all(b"cancelled").unwrap();
    let original = target(&path);
    let path = path.canonicalize().unwrap();
    let result = replacement::Original::new(&original, &path, &revision(ORIGINAL))
        .replace_cancellable(staged, Some(&AtomicBool::new(true)));
    assert!(matches!(result, Err(GuiError::FileExpired)));
    verify(&path, &before, false, &fork());
    command("/bin/chmod", &["+a", "everyone deny write"], &path);
    assert!(matches!(
        save(text_save(&path, "no")),
        Err(GuiError::ProjectFileWrite)
    ));
    verify(&path, &before, false, &fork());
    command("/bin/chmod", &["-a", "everyone deny write"], &path);
    fs::set_permissions(&path, fs::Permissions::from_mode(0o440)).unwrap();
    let protected = fs::metadata(&path).unwrap();
    assert!(protected.permissions().readonly());
    assert!(matches!(
        save(text_save(&path, "no")),
        Err(GuiError::ProjectFileWrite)
    ));
    verify(&path, &protected, false, &fork());
    assert_eq!(fs::read(&path).unwrap(), ORIGINAL);
}

#[test]
fn locked_files_and_unreadable_metadata_never_fall_back_to_a_lossy_save() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("locked.md");
    fs::write(&path, ORIGINAL).unwrap();
    let before = mark(&path, 0o640);
    command("/usr/bin/chflags", &["uchg"], &path);
    let result = save(text_save(&path, "new"));
    let flags = fs::metadata(&path).unwrap().st_flags();
    // Only restore the test fixture's own flag after observing the result.
    command("/usr/bin/chflags", &["nouchg"], &path);
    assert_ne!(flags & libc::UF_IMMUTABLE, 0);
    assert!(matches!(result, Err(GuiError::ProjectFileWrite)));
    verify(&path, &before, false, &fork());
    for entry in ["everyone deny readextattr", "everyone deny delete"] {
        command("/bin/chmod", &["+a", entry], &path);
        let result = save(text_save(&path, "new"));
        command("/bin/chmod", &["-a", entry], &path);
        assert!(matches!(result, Err(GuiError::ProjectFileWrite)));
        assert_eq!(fs::read(&path).unwrap(), ORIGINAL);
        verify(&path, &before, false, &fork());
    }
}

#[test]
fn a_metadata_verification_failure_discards_the_staged_file_and_keeps_the_original() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("too-large.txt");
    fs::write(&path, ORIGINAL).unwrap();
    let before = mark(&path, 0o640);
    let name = "org.remoteai.oversized";
    let value = vec![0x89; 256 * 1024 + 1];
    fsetxattr(
        File::open(&path).unwrap(),
        name,
        &value,
        XattrFlags::empty(),
    )
    .unwrap();
    assert!(matches!(
        save(text_save(&path, "no")),
        Err(GuiError::ProjectFileWrite)
    ));
    verify(&path, &before, false, &fork());
    let mut actual = vec![0; value.len()];
    let size = fgetxattr(File::open(&path).unwrap(), name, &mut actual).unwrap();
    assert_eq!(size, value.len());
    assert_eq!(actual, value);
    assert_eq!(fs::read(&path).unwrap(), ORIGINAL);
}

#[test]
fn staging_checks_the_parent_before_writing_a_draft_that_cannot_be_unlinked() {
    let project = tempfile::tempdir().unwrap();
    let dir = project.path();
    let path = dir.join("notes.md");
    fs::write(&path, ORIGINAL).unwrap();
    let before = mark(&path, 0o640);
    for acl in [
        "everyone deny delete_child",
        "everyone deny delete,file_inherit,only_inherit",
    ] {
        command("/bin/chmod", &["+a", acl], dir);
        let result = save(text_save(&path, "private draft"));
        command("/bin/chmod", &["-N"], dir);
        assert!(matches!(result, Err(GuiError::ProjectFileWrite)));
        assert_eq!(fs::read(&path).unwrap(), ORIGINAL);
        verify(&path, &before, false, &fork());
    }
    // A restriction on deleting the parent itself does not prevent replacing a child.
    command("/bin/chmod", &["+a", "everyone deny delete"], dir);
    let saved = save(text_save(&path, "saved"));
    command("/bin/chmod", &["-N"], dir);
    assert_eq!(saved.unwrap().revision, revision(b"saved"));
    verify(&path, &before, true, &fork());
}

#[test]
fn new_inherited_access_is_rejected_before_writing_but_matching_acls_are_preserved() {
    let project = tempfile::tempdir().unwrap();
    let dir = project.path();
    let original = dir.join("original.txt");
    fs::write(&original, ORIGINAL).unwrap();
    command(
        "/bin/chmod",
        &["+a", "everyone allow read,file_inherit,only_inherit"],
        dir,
    );
    assert!(matches!(
        replacement::stage(&original),
        Err(GuiError::ProjectFileWrite)
    ));
    assert_eq!(fs::read(&original).unwrap(), ORIGINAL);
    assert_eq!(fs::read_dir(dir).unwrap().count(), 1);
    let inherited = dir.join("inherited.txt");
    fs::write(&inherited, ORIGINAL).unwrap();
    let before = command("/bin/ls", &["-le"], &inherited);
    assert!(before.contains("inherited allow read"));
    save(text_save(&inherited, "saved")).unwrap();
    let after = command("/bin/ls", &["-le"], &inherited);
    assert!(before.lines().skip(1).eq(after.lines().skip(1)));
    assert_eq!(fs::read(&inherited).unwrap(), b"saved");
}

#[test]
fn a_swapped_or_linked_temp_file_cannot_replace_the_original() {
    for hard_link in [false, true] {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("notes.txt");
        fs::write(&path, ORIGINAL).unwrap();
        let before = mark(&path, 0o640);
        let staged = tempfile::NamedTempFile::new_in(root.path()).unwrap();
        let other = root.path().join("other");
        if hard_link {
            fs::hard_link(staged.path(), &other).unwrap();
        } else {
            fs::rename(staged.path(), &other).unwrap();
            fs::write(staged.path(), b"unexpected").unwrap();
        }
        let original = target(&path);
        let result = replacement::Original::new(
            &original,
            &path.canonicalize().unwrap(),
            &revision(ORIGINAL),
        )
        .replace(staged);
        assert!(matches!(result, Err(GuiError::ProjectFileWrite)));
        assert_eq!(fs::read(&path).unwrap(), ORIGINAL);
        assert!(fs::read(&other).unwrap().is_empty());
        fs::remove_file(other).unwrap();
        verify(&path, &before, false, &fork());
    }
}
