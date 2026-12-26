use super::*;
use crate::codex_gui::{
    attachment_uploads, cli_discovery_context, conversation_context, upload_policy::UploadLimits,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use std::path::Path;

fn file(module: &str, name: &str) -> Value {
    json!({"kind":"file", "name":name, "path":"", "data":STANDARD.encode(b"{}"),
           "discovery":{"module":module, "id":Uuid::new_v4(), "binding":Uuid::new_v4()}})
}

fn send(files: Value) -> Value {
    json!({"operation":"send","threadId":"thread","text":"Check","images":[],"attachments":files,
        "access":"workspace-write"})
}

fn materialize(value: Value, path: &Path) -> Result<(Vec<Grant>, Value)> {
    let mut request = serde_json::from_value(value).map_err(|_| GuiError::InvalidRequest)?;
    attachment_uploads::prepare_request(&mut request, path, UploadLimits::default())?;
    let grants = prepare(&mut request, true);
    let (_, params) = request.into_rpc()?;
    Ok((grants, params))
}

#[test]
fn ssh_identifies_the_module_and_its_existing_operations() {
    let part = conversation_context::ssh("dev", "staging").unwrap();
    let payload: Value =
        serde_json::from_str(part["text"].as_str().unwrap().lines().nth(1).unwrap()).unwrap();
    assert_eq!(payload["module"], "ssh");
    assert_eq!(
        payload["tools"],
        json!(["gui_ssh_profiles", "gui_ssh_execute", "gui_ssh_terminal"])
    );
    assert_eq!(payload["id"], "dev");
    assert!(payload.get("binding").is_none());
}

#[test]
fn source_is_explicit_bounded_and_separate_from_visible_history() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().canonicalize().unwrap();
    for (module, name) in [
        ("mind-map", "[Mind map] test.json"),
        ("notes", "note.md"),
        ("boards", "drawing.excalidraw"),
        ("workbooks", "plan.xlsx"),
        ("presentations", "release.pptx"),
    ] {
        let selected = file(module, name);
        let (grants, params) = materialize(send(json!([selected])), &root).unwrap();
        assert_eq!(grants.len(), 1);
        assert!(grants[0].writable);
        let text = params["input"][2]["text"].as_str().unwrap();
        assert!(
            text.contains("gui_discovery_document") && text.contains(module) && text.contains(name)
        );
        assert!(text.contains(&grants[0].reference.to_string()));
        assert!(text.contains(&grants[0].id));
        assert!(!params.to_string().contains(&grants[0].binding.to_string()));
        let mut history = json!({"type":"userMessage","content":params["input"]});
        conversation_context::display(&mut history);
        assert_eq!(history["content"].as_array().unwrap().len(), 2);
        assert!(!history.to_string().contains("gui_discovery_document"));
    }
}

#[test]
fn plain_uploads_and_preview_only_workbooks_do_not_get_capabilities() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().canonicalize().unwrap();
    let mut recent = file("workbooks", "view.xlsx");
    recent["discovery"] = json!({"module":"workbooks"});
    let ordinary = json!({"kind":"file","name":"[Mind map] test.json","data":"e30=","path":""});
    let (grants, params) = materialize(send(json!([ordinary, recent])), &root).unwrap();
    assert!(grants.is_empty());
    assert_eq!(params["input"].as_array().unwrap().len(), 4);
    assert!(!params.to_string().contains("gui_discovery_document"));
    assert!(params.to_string().contains("workbooks"));
    assert!(!params.to_string().contains("mind-map"));
}

#[test]
fn rejects_invalid_upload_bindings_before_writing_files() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().canonicalize().unwrap();
    for (field, value) in [
        ("module", json!("other")),
        ("module", json!("notes")),
        ("binding", Value::Null),
        ("id", json!("../../private")),
        ("token", json!("secret")),
    ] {
        let mut item = file("mind-map", "x.json");
        item["discovery"][field] = value;
        assert!(materialize(send(json!([item])), &root).is_err());
    }
    let mut disk = file("notes", "local.md");
    disk["path"] = json!(root.join("local.md"));
    disk["data"] = Value::Null;
    assert!(materialize(send(json!([disk])), &root).is_err());
    assert!(!root.join("attachments").exists());
}

#[test]
fn cli_only_receives_context_for_the_snapshot() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().canonicalize().unwrap();
    let selected = file("mind-map", "test.json");
    let mut files: Vec<AttachmentInput> = serde_json::from_value(json!([selected])).unwrap();
    attachment_uploads::prepare_files(
        &mut files,
        TransferMode::Relay,
        &root,
        UploadLimits::default(),
    )
    .unwrap();
    let context = cli_discovery_context(&files).unwrap();
    assert!(context.contains("mind-map") && context.contains("snapshot"));
    assert!(!context.contains("gui_discovery_document"));
    assert!(!context.contains(selected["discovery"]["binding"].as_str().unwrap()));
    assert!(serde_json::to_value(files).unwrap()[0]
        .get("discovery")
        .is_none());
}
