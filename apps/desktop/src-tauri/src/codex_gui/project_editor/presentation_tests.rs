use super::super as editor;
use super::super::{revision, transfer, Save};
use super::*;
use serde_json::json;
use std::io::{Cursor, Read, Write};
use zip::{write::SimpleFileOptions, ZipArchive, ZipWriter};

fn fixture() -> &'static [u8] {
    static DECK: std::sync::OnceLock<Vec<u8>> = std::sync::OnceLock::new();
    // The desktop crate and the isolated project-editor harness use different manifest roots.
    DECK.get_or_init(|| {
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .ancestors()
            .find_map(|root| fs::read(root.join("apps/desktop/e2e/fixtures/milestones.pptx")).ok())
            .expect("missing milestones.pptx")
    })
}
const NAME: &str = "slides.PPTX";

fn target(root: &Path) -> Target {
    serde_json::from_value(json!({"cwd": execution_path(root), "path": NAME})).unwrap()
}

fn changed(part: &str, before: &str, after: &str) -> Vec<u8> {
    let mut source = ZipArchive::new(Cursor::new(fixture())).unwrap();
    let mut out = ZipWriter::new(Cursor::new(Vec::new()));
    for index in 0..source.len() {
        let mut entry = source.by_index(index).unwrap();
        if entry.name() != part {
            out.raw_copy_file(entry).unwrap();
            continue;
        }
        let mut text = String::new();
        entry.read_to_string(&mut text).unwrap();
        assert!(text.contains(before));
        out.start_file(part, SimpleFileOptions::default()).unwrap();
        out.write_all(text.replace(before, after).as_bytes())
            .unwrap();
    }
    out.finish().unwrap().into_inner()
}

fn upload(root: &Path, bytes: &[u8]) -> Save {
    serde_json::from_value(json!({
        "cwd": execution_path(root), "path": NAME, "revision": revision(fixture()),
        "upload": { "token": uuid::Uuid::new_v4(), "offset":0, "size": bytes.len(),
            "presentation": true, "data":STANDARD.encode(bytes), "finish":true }
    }))
    .unwrap()
}

#[tokio::test]
async fn opted_in_editor_can_save_and_reopen_without_changing_legacy_read_contract() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join(NAME);
    fs::write(&path, fixture()).unwrap();
    let body = json!({"cwd": execution_path(root.path()), "path": NAME,
        "window":{"token":uuid::Uuid::new_v4(), "open":true}});
    let request = |body| async move {
        editor::read(serde_json::from_value(body).unwrap())
            .await
            .unwrap()
            .data
    };
    let old = request(body.clone()).await;
    assert_eq!(old["kind"], "binary");
    assert_eq!(old["readOnly"], true);
    assert!(old.get("presentationPackage").is_none());
    let mut new = body;
    new["presentationPackage"] = true.into();
    let current = request(new.clone()).await;
    assert_eq!(current["kind"], "presentation");
    assert_eq!(current["presentationPackage"], true);
    assert_eq!(current["readOnly"], false);
    assert_eq!(current["data"], STANDARD.encode(fixture()));
    let bytes = changed("ppt/slides/slide1.xml", "Milestones", "Release");
    let request_save = editor::WriteRequest::Text(upload(root.path(), &bytes));
    let reply = editor::write(request_save).await.unwrap().data;
    assert_eq!(reply["kind"], "presentation");
    assert_eq!(reply["revision"], revision(&bytes));
    assert!(reply.get("data").is_none());
    assert_eq!(request(new).await["data"], STANDARD.encode(&bytes));
    assert_eq!(fs::read(&path).unwrap(), bytes);
    assert!(matches!(
        transfer::write(upload(root.path(), fixture())),
        Err(GuiError::ProjectFileConflict)
    ));
    assert_eq!(fs::read(&path).unwrap(), bytes);
}

#[test]
fn malformed_and_misdirected_uploads_leave_the_original_intact() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join(NAME);
    fs::write(&path, fixture()).unwrap();
    let wrong = changed("[Content_Types].xml", DECK_TYPE, "application/octet-stream");
    let broken = changed(
        "ppt/_rels/presentation.xml.rels",
        "slides/slide1.xml",
        "slides/missing.xml",
    );
    let invalid = changed("ppt/slides/slide1.xml", "p:cSld", "p:invalid");
    for bytes in [&b"PK\x03\x04"[..], &wrong, &broken, &invalid] {
        assert!(transfer::write(upload(root.path(), bytes)).is_err());
    }
    let mut request = upload(root.path(), fixture());
    request.upload.as_mut().unwrap().workbook = true;
    assert!(transfer::write(request).is_err());
    let mut request = upload(root.path(), fixture());
    request.upload.as_mut().unwrap().presentation = false;
    assert!(transfer::write(request).is_err());
    for name in ["slides.txt", "legacy.ppt", "other.xlsx"] {
        let target = root.path().join(name);
        fs::write(&target, fixture()).unwrap();
        let mut request = upload(root.path(), fixture());
        request.target.path = name.to_owned();
        assert!(transfer::write(request).is_err());
        assert_eq!(fs::read(&target).unwrap(), fixture());
    }
    assert_eq!(fs::read(&path).unwrap(), fixture());
    assert_eq!(fs::read_dir(root.path()).unwrap().count(), 4);
}

#[test]
fn protected_and_read_only_decks_cannot_be_replaced() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join(NAME);
    let protected = changed(
        DECK,
        "</p:presentation>",
        "<p:modifyVerifier/></p:presentation>",
    );
    fs::write(&path, &protected).unwrap();
    let reply = read(&target(root.path())).unwrap().data;
    assert_eq!(reply["readOnly"], true);
    let mut request = upload(root.path(), fixture());
    request.revision = revision(&protected);
    assert!(transfer::write(request).is_err());
    assert_eq!(fs::read(&path).unwrap(), protected);
    fs::write(&path, fixture()).unwrap();
    assert!(transfer::write(upload(root.path(), &protected)).is_err());
    let original = fs::metadata(&path).unwrap().permissions();
    let mut permissions = original.clone();
    permissions.set_readonly(true);
    fs::set_permissions(&path, permissions).unwrap();
    assert_eq!(read(&target(root.path())).unwrap().data["readOnly"], true);
    assert!(transfer::write(upload(root.path(), fixture())).is_err());
    fs::set_permissions(&path, original).unwrap();
    assert_eq!(fs::read(&path).unwrap(), fixture());
}
