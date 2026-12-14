use super::*;
use serde_json::json;

#[test]
fn cli_files_use_the_same_upload_limits_and_only_forward_real_paths() {
    let root = std::env::temp_dir().join(format!("csw-cli-upload-{}", uuid::Uuid::new_v4()));
    fs::create_dir(&root).unwrap();
    let root = root.canonicalize().unwrap();
    let mut files: Vec<AttachmentInput> = serde_json::from_value(json!([
        {"kind":"file", "name":"notes.md", "path":"", "data":"aGVsbG8="},
        {"kind":"folder", "name":"project", "path":root}
    ]))
    .unwrap();
    let small = UploadLimits {
        file_bytes: 4,
        total_bytes: 4,
    };
    assert!(prepare_files(&mut files, TransferMode::Relay, &root, small).is_err());
    assert!(!root.join("attachments").exists());
    prepare_files(&mut files, TransferMode::Direct, &root, small).unwrap();
    let payload = serde_json::to_value(&files).unwrap();
    assert!(payload[0].get("data").is_none());
    let target = Path::new(payload[0]["path"].as_str().unwrap())
        .canonicalize()
        .unwrap();
    assert!(target.starts_with(&root));
    assert_eq!(fs::read(target).unwrap(), b"hello");
    for invalid in [
        json!({"kind":"file","name":"a","path":"relative"}),
        json!({"kind":"conversation","name":"a","path":"codex-thread://../bad"}),
        json!({"kind":"file","name":"a","path":files[0].path,"data":"aGVsbG8="}),
        json!({"kind":"folder","name":"a","path":"","data":"aGVsbG8="}),
    ] {
        let mut bad: AttachmentInput = serde_json::from_value(invalid).unwrap();
        assert!(prepare_files(
            std::slice::from_mut(&mut bad),
            TransferMode::Direct,
            &root,
            small
        )
        .is_err());
    }
    assert!(root.starts_with(std::env::temp_dir().canonicalize().unwrap()));
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn cli_conversation_references_are_checked_and_deduplicated_before_any_reads() {
    let root = std::env::temp_dir();
    let mentions: Vec<_> = (0..9)
        .map(|n| {
            json!({"kind":"conversation","name":"Plan",
        "path": format!("codex-thread://reference-{n}")})
        })
        .collect();
    let mut items: Vec<AttachmentInput> = serde_json::from_value(json!(mentions)).unwrap();
    assert!(prepare_files(
        &mut items,
        TransferMode::Relay,
        &root,
        UploadLimits::default()
    )
    .is_err());
    items[8].path = items[7].path.clone();
    let references = prepare_files(
        &mut items,
        TransferMode::Relay,
        &root,
        UploadLimits::default(),
    )
    .unwrap();
    assert_eq!(references.len(), 8);
    assert_eq!(references[0], "reference-0");
    items[0].data = Some("aGVsbG8=".to_owned());
    assert!(prepare_files(
        &mut items,
        TransferMode::Direct,
        &root,
        UploadLimits::default()
    )
    .is_err());
}

#[test]
fn p2p_uploads_bypass_size_caps_without_exempting_relay_messages_in_the_same_batch() {
    let root = std::env::temp_dir().join(format!("csw-direct-upload-{}", uuid::Uuid::new_v4()));
    fs::create_dir(&root).unwrap();
    let root = root.canonicalize().unwrap();
    let bytes = vec![1; 4 * 1024 * 1024];
    let input = json!({"text": "", "images": [], "transferMode": "direct", "attachments": [{
        "kind": "file", "name": "large.txt", "path": "", "data": STANDARD.encode(&bytes)
    }]});
    let mut relay = input.clone();
    relay["transferMode"] = json!("relay");
    let mut mixed = serde_json::from_value(json!({"operation": "sendBatch", "threadId": "unused",
        "messages": [input.clone(), relay]}))
    .unwrap();
    assert!(prepare_request(&mut mixed, &root, UploadLimits::default()).is_err());
    assert!(!root.join("attachments").exists());
    let mut direct = serde_json::from_value(json!({"operation": "sendBatch", "threadId": "unused",
        "messages": [input.clone(), input]}))
    .unwrap();
    prepare_request(&mut direct, &root, UploadLimits::default()).unwrap();
    let GuiRequest::SendBatch { messages, .. } = direct else {
        panic!("batch")
    };
    for message in messages {
        let target = Path::new(&message.attachments[0].path)
            .canonicalize()
            .unwrap();
        assert!(target.starts_with(&root));
        assert_eq!(fs::read(target).unwrap(), bytes);
    }
    assert!(root.starts_with(std::env::temp_dir().canonicalize().unwrap()));
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn p2p_uploads_still_reject_invalid_data() {
    let root = std::env::temp_dir().join(format!("csw-direct-invalid-{}", uuid::Uuid::new_v4()));
    let mut request = serde_json::from_value(json!({"operation": "send", "threadId": "unused",
    "transferMode": "direct", "text": "", "images": [], "attachments": [{
        "kind": "file", "name": "invalid.txt", "path": "", "data": "!invalid!"
    }]}))
    .unwrap();
    assert!(prepare_request(&mut request, &root, UploadLimits::default()).is_err());
    assert!(!root.exists());
}

#[test]
fn phone_bytes_are_saved_inside_app_storage_and_not_forwarded_as_phone_paths() {
    let root = std::env::temp_dir().join(format!("csw-upload-test-{}", uuid::Uuid::new_v4()));
    fs::create_dir(&root).unwrap();
    let root = root.canonicalize().unwrap();
    let mut request: GuiRequest = serde_json::from_value(json!({
        "operation": "send", "threadId": uuid::Uuid::new_v4().to_string(), "text": "", "images": [],
        "attachments": [{ "kind": "file", "name": "../../note.txt", "path": "", "data": "aGVsbG8=" }]
    })).unwrap();
    prepare_request(&mut request, &root, UploadLimits::default()).unwrap();
    let GuiRequest::Send {
        ref attachments, ..
    } = request
    else {
        panic!("send")
    };
    let target = Path::new(&attachments[0].path);
    assert!(target.canonicalize().unwrap().starts_with(&root));
    assert_eq!(fs::read(target).unwrap(), b"hello");
    assert!(attachments[0].data.is_none());
    let (_, params) = request.into_rpc().unwrap();
    assert!(params["input"].to_string().contains("note.txt"));
    assert!(!params["input"].to_string().contains("aGVsbG8="));
    assert!(root.starts_with(std::env::temp_dir().canonicalize().unwrap()));
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn rejects_invalid_uploads_before_writing() {
    let root = std::env::temp_dir().join(format!("csw-invalid-upload-{}", uuid::Uuid::new_v4()));
    for attachment in [
        json!({"kind": "plugin", "name": "plugin", "path": "plugin://demo", "data": "aGVsbG8="}),
        json!({"kind": "file", "name": "note.txt", "path": "/user/file", "data": "aGVsbG8="}),
        json!({"kind": "file", "name": "note.txt", "path": "", "data": "!invalid!"}),
        json!({"kind": "file", "name": "note.txt", "path": "", "data": ""}),
        json!({"kind": "file", "name": "note.txt", "path": "", "data": "A".repeat(4 * 1024 * 1024 + 16)}),
    ] {
        let mut request = serde_json::from_value(json!({"operation": "send", "threadId": "unused",
            "text": "", "images": [], "attachments": [attachment]}))
        .unwrap();
        assert!(prepare_request(&mut request, &root, UploadLimits::default()).is_err());
        assert!(!root.exists());
    }
}

#[test]
fn decodes_uploads_above_two_mb_using_the_configured_limit() {
    let bytes = vec![1; 4 * 1024 * 1024];
    let item = serde_json::from_value(json!({
        "kind": "file", "name": "notes.txt", "path": "", "data": STANDARD.encode(&bytes)
    }))
    .unwrap();
    assert!(decode(&item, UploadLimits::default().file_bytes).is_err());
    assert_eq!(decode(&item, bytes.len()).unwrap(), bytes);
    for size in [bytes.len(), bytes.len() + 1] {
        let item = serde_json::from_value(json!({
            "kind": "file", "name": "notes.txt", "path": "", "data": STANDARD.encode(vec![1; size])
        }))
        .unwrap();
        assert_eq!(decode(&item, bytes.len()).is_ok(), size == bytes.len());
    }
}

#[test]
fn total_limits_count_decoded_bytes_and_reject_the_whole_batch_before_writing() {
    let root = std::env::temp_dir().join(format!("csw-total-upload-{}", uuid::Uuid::new_v4()));
    let file = json!({"kind": "file", "name": "notes.txt", "path": "", "data": "YQ=="});
    let mut request =
        serde_json::from_value(json!({"operation": "sendBatch", "threadId": "unused",
        "messages": [{"text": "", "images": [], "attachments": [file.clone(), file]}]}))
        .unwrap();
    assert!(prepare_request(
        &mut request,
        &root,
        UploadLimits {
            file_bytes: 1,
            total_bytes: 1
        }
    )
    .is_err());
    assert!(!root.exists());
    fs::create_dir(&root).unwrap();
    let root = root.canonicalize().unwrap();
    prepare_request(
        &mut request,
        &root,
        UploadLimits {
            file_bytes: 1,
            total_bytes: 2,
        },
    )
    .unwrap();
    assert_eq!(fs::read_dir(root.join("attachments")).unwrap().count(), 2);
    assert!(root.starts_with(std::env::temp_dir().canonicalize().unwrap()));
    fs::remove_dir_all(root).unwrap();
}
