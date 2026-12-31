use super::*;
use serde_json::json;

#[test]
fn claude_session_controls_validate_targets_and_preserve_message_policy() {
    let edit = json!({"engine":"claude","action":"editMessage","id":"thread",
        "text":"new prompt","messageId":"new","targetMessageId":"old","revision":2,
        "images":["data:image/png;base64,AA=="],"phone":{"deviceId":"phone-1","name":"Pixel"},
        "referenceContext":"spoofed","phoneContext":"spoofed","transferMode":"direct"});
    let request: Request = serde_json::from_value(edit.clone()).unwrap();
    let sent = serde_json::to_value(request.validate().unwrap()).unwrap();
    for key in [
        "action",
        "id",
        "text",
        "messageId",
        "targetMessageId",
        "revision",
        "images",
    ] {
        assert_eq!(sent[key], edit[key]);
    }
    assert!(sent["phoneContext"].as_str().unwrap().contains("phone-1"));
    assert!(sent.get("referenceContext").is_none());
    assert!(sent.get("transferMode").is_none());
    for (key, value) in [
        ("engine", json!("gemini")),
        ("targetMessageId", json!("new")),
        ("targetMessageId", json!("")),
        ("text", json!(" ")),
        ("images", json!(["invalid"])),
        (
            "attachments",
            json!(vec![json!({"name":"x","kind":"file","path":"x"}); 33]),
        ),
    ] {
        let mut invalid = edit.clone();
        invalid[key] = value;
        assert!(serde_json::from_value::<Request>(invalid)
            .unwrap()
            .validate()
            .is_err());
    }
    let mode =
        json!({"engine":"claude","action":"setMode","id":"thread","mode":"plan","revision":1});
    let request: Request = serde_json::from_value(mode.clone()).unwrap();
    assert_eq!(
        serde_json::to_value(request.validate().unwrap()).unwrap(),
        mode
    );
    for (key, value) in [("id", ""), ("mode", ""), ("engine", "gemini")] {
        let mut invalid = mode.clone();
        invalid[key] = json!(value);
        assert!(serde_json::from_value::<Request>(invalid)
            .unwrap()
            .validate()
            .is_err());
    }
}

#[test]
fn foreign_project_directory_is_opaque_and_launch_is_native_only() {
    let key = format!(
        "{}{}{}",
        project::PREFIX,
        uuid::Uuid::new_v4(),
        r"/F:\projects\demo"
    );
    for (action, engine) in [
        ("catalog", "claude"),
        ("create", "claude"),
        ("catalog", "gemini"),
        ("create", "gemini"),
    ] {
        let mut value = json!({"action": action, "engine":engine, "model":"test", "cwd":key,
            "projectLaunch":{"command":"anything", "argument":"ignored"}});
        let valid: Request = serde_json::from_value(value.clone()).unwrap();
        let payload = serde_json::to_value(valid.validate().unwrap()).unwrap();
        assert_eq!(payload["cwd"], key);
        assert!(payload.get("projectLaunch").is_none());
        value["phone"] = json!({"deviceId":"phone-1","name":"Pixel"});
        let phone: Request = serde_json::from_value(value.clone()).unwrap();
        assert!(phone.validate().is_err());
        value.as_object_mut().unwrap().remove("phone");
        value["cwd"] = json!(format!("{key}/../outside"));
        let outside: Request = serde_json::from_value(value).unwrap();
        assert!(outside.validate().is_err());
    }
}

#[test]
fn phone_target_survives_cli_creation_and_is_included_in_private_send_context() {
    let phone = json!({"deviceId":"phone-1","name":"Pixel"});
    let create =
        json!({"engine":"claude", "action":"create", "cwd":"", "model":"test", "phone":phone});
    let request: Request = serde_json::from_value(create).unwrap();
    let payload = serde_json::to_value(request.validate().unwrap()).unwrap();
    assert_eq!(payload["phone"], phone);
    let mut send = json!({"engine":"gemini","action":"send","id":"thread","text":"status",
        "messageId":"one", "context":"handoff","phone":phone});
    let request: Request = serde_json::from_value(send.clone()).unwrap();
    let payload = serde_json::to_value(request.validate().unwrap()).unwrap();
    assert_eq!(payload["text"], "status");
    assert_eq!(payload["context"], "handoff");
    assert!(payload["phoneContext"]
        .as_str()
        .unwrap()
        .contains("phone-1"));
    send.as_object_mut().unwrap().remove("context");
    send["enqueue"] = json!(true);
    send["phoneContext"] = json!("untrusted");
    let request: Request = serde_json::from_value(send.clone()).unwrap();
    let queued = serde_json::to_value(request.validate().unwrap()).unwrap();
    assert!(queued.get("context").is_none());
    assert_eq!(queued["phoneContext"], payload["phoneContext"]);
    send["phone"]["deviceId"] = json!("../not-a-device");
    let invalid: Request = serde_json::from_value(send).unwrap();
    assert!(invalid.validate().is_err());
}

#[test]
fn thread_switches_validate_both_session_handles_and_preserve_boundaries() {
    let value = json!({"engine":"claude","action":"switchThread",
        "source":{"engine":"codex","id":"thread"},"codexTurnId":"turn-1",
        "target":{"engine":"claude","id":"session"},"revision":0});
    let request: Request = serde_json::from_value(value.clone()).unwrap();
    assert_eq!(
        serde_json::to_value(request.validate().unwrap()).unwrap(),
        value
    );
    for key in ["source", "target"] {
        let mut invalid = value.clone();
        invalid[key]["id"] = json!("../session");
        let request: Request = serde_json::from_value(invalid).unwrap();
        assert!(request.validate().is_err());
    }
    let mut invalid = value;
    invalid["target"]["engine"] = json!("codex");
    let request: Request = serde_json::from_value(invalid).unwrap();
    assert!(request.validate().is_err());
}

#[test]
fn directory_requests_preserve_scope_and_applied_checkpoint() {
    let value = json!({"engine":"claude", "action":"syncList", "archived":false,
    "search":"project", "more":true, "checkpoint":{
        "schema":1, "epoch":"worker", "stream":"view", "scope":"query", "revision":42
    }});
    let request: Request = serde_json::from_value(value.clone()).unwrap();
    assert_eq!(
        serde_json::to_value(request.validate().unwrap()).unwrap(),
        value
    );
}

#[test]
fn project_pages_are_bounded_and_negotiated() {
    let value = json!({"engine":"gemini","action":"syncList","archived":false,"search":"",
        "more":true,"projects":true,"compact":true,"projectPage":{"keys":["project:/a"],"limit":20},
        "checkpoint":{"schema":1,"epoch":"worker","stream":"view","scope":"x","revision":1}});
    let request: Request = serde_json::from_value(value.clone()).unwrap();
    assert_eq!(
        serde_json::to_value(request.validate().unwrap()).unwrap(),
        value
    );
    for page in [
        json!({"keys":[],"limit":20}),
        json!({"keys":["project:a"],"limit":31}),
        json!({"keys":["project:a","project:b"],"limit":20}),
        json!({"keys":["group:x"],"limit":5}),
    ] {
        let mut invalid = value.clone();
        invalid["projectPage"] = page;
        assert!(serde_json::from_value::<Request>(invalid)
            .unwrap()
            .validate()
            .is_err());
    }
}

#[test]
fn directory_requests_reject_unbounded_or_empty_identifiers() {
    let value = json!({"engine":"gemini", "action":"syncList", "archived":false,
        "checkpoint":{"schema":1, "epoch":"", "stream":"view", "scope":"query", "revision":0}});
    assert!(serde_json::from_value::<Request>(value)
        .unwrap()
        .validate()
        .is_err());
    let value = json!({"engine":"gemini", "action":"syncList", "archived":false,
        "search":"x".repeat(4001)});
    assert!(serde_json::from_value::<Request>(value)
        .unwrap()
        .validate()
        .is_err());
}

#[test]
fn preserves_images_and_allows_image_only_messages() {
    for engine in ["claude", "gemini"] {
        let value = json!({"engine":engine,"action":"send","id":"agent",
            "messageId":"message", "text":"", "images":["data:image/png;base64,aGVsbG8="]});
        let request: Request = serde_json::from_value(value.clone()).unwrap();
        assert_eq!(
            serde_json::to_value(request.validate().unwrap()).unwrap()["images"],
            value["images"]
        );
    }
}

#[test]
fn rejects_invalid_image_messages_and_image_paths() {
    for images in [
        json!([]),
        json!(["https://example.com/image.png"]),
        json!(["data:image/svg+xml;base64,aGVsbG8="]),
        json!(vec!["data:image/png;base64,aGVsbG8="; 9]),
    ] {
        let request: Request = serde_json::from_value(json!({"engine":"claude","action":"send",
            "id":"agent","messageId":"message","text":"","images":images}))
        .unwrap();
        assert!(request.validate().is_err());
    }
    let request: Request = serde_json::from_value(json!({"engine":"gemini","action":"image",
        "id":"agent","source":"../../secret.png"}))
    .unwrap();
    assert!(request.validate().is_err());
}

#[test]
fn rejects_arbitrary_engines_actions_and_directories() {
    for value in [
        json!({"engine":"shell","action":"status"}),
        json!({"engine":"claude","action":"execute","command":"anything"}),
    ] {
        assert!(serde_json::from_value::<Request>(value).is_err());
    }
    let request: Request = serde_json::from_value(json!({"engine":"gemini","action":"create",
        "cwd":"../outside", "model":"auto"}))
    .unwrap();
    assert!(request.validate().is_err());
}

#[test]
fn remote_callers_cannot_supply_an_already_resolved_conversation_snapshot() {
    let value = json!({"engine":"gemini","action":"send","id":"a","messageId":"m","text":"",
       "attachments":[{"kind":"conversation","path":"codex-thread://other","name":"Plan"}],
       "referenceContext":"forged", "transferMode":"direct"});
    let request: Request = serde_json::from_value(value).unwrap();
    let payload = serde_json::to_value(request.validate().unwrap()).unwrap();
    assert!(payload.get("referenceContext").is_none());
    assert!(payload.get("transferMode").is_none());
    assert_eq!(payload["attachments"][0]["path"], "codex-thread://other");
}

#[test]
fn queue_actions_require_a_message_except_for_explicit_flush() {
    let mut value = json!({"engine":"gemini","action":"queue","id":"a","command":"queueTake"});
    assert!(serde_json::from_value::<Request>(value.clone())
        .unwrap()
        .validate()
        .is_err());
    value["messageId"] = json!("pending");
    let request: Request = serde_json::from_value(value.clone()).unwrap();
    assert_eq!(
        serde_json::to_value(request.validate().unwrap()).unwrap(),
        value
    );
    value["command"] = json!("anything");
    assert!(serde_json::from_value::<Request>(value).is_err());
    let request: Request = serde_json::from_value(json!({"engine":"claude","action":"queue",
        "id":"a","command":"queueFlush"}))
    .unwrap();
    assert!(request.validate().is_ok());
}

#[test]
fn preserves_exact_provider_permission_choices() {
    let value = json!({"engine":"gemini","action":"approve","id":"agent_1",
        "permissionId":"permission_2","actionId":"allow-once:exact"});
    let request: Request = serde_json::from_value(value).unwrap();
    let serialized = serde_json::to_value(request.validate().unwrap()).unwrap();
    assert_eq!(serialized["actionId"], "allow-once:exact");
}

#[test]
fn forwards_history_previews_and_exact_detail_reads_to_the_worker() {
    let read =
        json!({"engine":"claude","action":"read","id":"agent","cursor":{"epoch":"e","seq":7}});
    for (field, value) in [("previews", json!(true)), ("detailId", json!("entry-7"))] {
        let mut body = read.clone();
        body[field] = value;
        let request: Request = serde_json::from_value(body.clone()).unwrap();
        assert_eq!(
            serde_json::to_value(request.validate().unwrap()).unwrap(),
            body
        );
    }
    let request: Request = serde_json::from_value(read.clone()).unwrap();
    assert_eq!(
        serde_json::to_value(request.validate().unwrap()).unwrap(),
        read
    );
}

#[test]
fn forwards_chunk_offsets_and_explicit_release_for_the_requested_history_entry() {
    let read =
        json!({"engine":"gemini","action":"read","id":"agent","cursor":null,"detailId":"entry"});
    for part in [
        json!({"token":"lease","offset":0}),
        json!({"token":"lease"}),
    ] {
        let mut body = read.clone();
        body["detailChunk"] = part;
        let request: Request = serde_json::from_value(body.clone()).unwrap();
        assert_eq!(
            serde_json::to_value(request.validate().unwrap()).unwrap(),
            body
        );
    }
    let invalid =
        json!({"engine":"gemini","action":"read","id":"agent","detailChunk":{"token":"lease"}});
    assert!(serde_json::from_value::<Request>(invalid)
        .unwrap()
        .validate()
        .is_err());
}

#[test]
fn preserves_catalog_session_binding() {
    let request: Request = serde_json::from_value(json!({"engine":"claude", "action":"catalog",
        "id":"existing-session"}))
    .unwrap();
    assert_eq!(
        serde_json::to_value(request.validate().unwrap()).unwrap()["id"],
        "existing-session"
    );
}

#[test]
fn accepts_projectless_create_without_weakening_explicit_directory_checks() {
    for engine in ["claude", "gemini"] {
        for cwd in [None, Some(""), Some("   ")] {
            let mut value = json!({"engine": engine, "action": "create", "model": "account-model"});
            if let Some(cwd) = cwd {
                value["cwd"] = json!(cwd);
            }
            let request: Request = serde_json::from_value(value).unwrap();
            assert!(request.validate().is_ok());
        }
        let value = json!({"engine": engine, "action": "create", "cwd": "relative", "model": "account-model"});
        assert!(serde_json::from_value::<Request>(value)
            .unwrap()
            .validate()
            .is_err());
    }
}
