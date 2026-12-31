use super::*;

#[tokio::test]
async fn webhook_appends_use_the_saved_access_of_the_target_child() {
    use crate::codex_gui::conversation_tools::tests::access_tests::append_after_downgrade;
    let project = tempfile::tempdir().unwrap();
    let call = serde_json::from_value(json!({
        "action":"conversation.append","requestId":"hook-fixture-1","threadId":"target",
        "message":"补充要求","cwd":project.path()
    }))
    .unwrap();
    let mutation = prepare_mutation(call, async {
        panic!("append must not load draft settings")
    })
    .await
    .unwrap();
    mutation.validate().unwrap();
    let Mutation::Send(args) = mutation else {
        panic!("expected append")
    };
    assert_eq!(args.expected_cwd.as_deref(), project.path().to_str());
    let receipt = public_receipt(append_after_downgrade(args).await);
    assert_eq!(
        receipt,
        json!({"threadId":"target","turnId":"second","status":"sent"})
    );
}

#[tokio::test]
async fn check_projects_before_claiming_a_delivery() {
    let root = tempfile::tempdir().unwrap();
    let folder = root.path().to_string_lossy().into_owned();
    let missing = root.path().join("missing").to_string_lossy().into_owned();
    assert!(check_project(Some(missing)).await.is_err());
    let request = Some(folder);
    assert_eq!(check_project(request.clone()).await.unwrap(), request);
    assert_eq!(check_project(None).await.unwrap(), None);
}

#[test]
fn stale_stop_cannot_interrupt_a_later_turn() {
    let response = json!({"thread":{"id":"th","status":{"type":"active"},"turns":[
        {"id":"old","status":"completed"}, {"id":"new","status":"inProgress"}]}});
    assert!(interrupt_request("th", "old", &response).is_err());
    assert!(interrupt_request("other", "new", &response).is_err());
    let idle = json!({"thread":{"id":"th","status":{"type":"idle"},"turns":[]}});
    assert!(interrupt_request("th", "new", &idle).is_err());
    let (method, params) = interrupt_request("th", "new", &response)
        .unwrap()
        .into_rpc()
        .unwrap();
    assert_eq!(method, "turn/interrupt");
    assert_eq!(params, json!({"threadId":"th", "turnId":"new"}));
}

#[test]
fn webhook_controls_allow_only_typed_local_conversation_calls() {
    for request in [
        json!({"action":"project.list","cursor":"50","search":"saved"}),
        json!({
            "action":"conversation.append","requestId":"hook-x-2","message":"continue","threadId":"th","cwd":"/repo"
        }),
        json!({"action":"conversation.read","threadId":"th","cwd":"/repo"}),
        json!({"action":"conversation.list","cwd":"/repo"}),
        json!({"action":"conversation.create","requestId":"hook-x-1","message":"start"}),
        json!({"action":"conversation.append","requestId":"hook-x-2","message":"continue","threadId":"th"}),
        json!({"action":"conversation.list","search":"review"}),
        json!({"action":"conversation.read","threadId":"th"}),
        json!({"action":"conversation.stop","threadId":"th","turnId":"turn"}),
    ] {
        assert!(
            serde_json::from_value::<Call>(request.clone()).is_ok(),
            "{request}"
        );
    }
    for request in [
        json!({"action":"project.list","cwd":"/private"}),
        json!({"action":"project.list","threadId":"th"}),
        json!({"action":"message","message":"review"}),
        json!({"action":"conversation.create","message":"start"}),
        json!({"action":"conversation.create","requestId":"r","message":"hi","access":"full"}),
        json!({"action":"conversation.append","requestId":"r","message":"hi","threadId":"th",
            "access":"danger-full-access"}),
        json!({"action":"conversation.append","requestId":"r","message":"hi","threadId":"th","deviceId":"other"}),
        json!({"action":"conversation.stop","threadId":"th"}),
        json!({"action":"conversation.read","threadId":"th","url":"https://example.test"}),
        json!({"action":"gui_ssh_execute","arguments":{}}),
    ] {
        assert!(serde_json::from_value::<Call>(request).is_err());
    }
    assert!(validate_project(None).is_ok());
    for path in [
        r"\\host\share",
        "//host/share",
        "../unsafe",
        "C:relative",
        "",
    ] {
        assert!(validate_project(Some(path)).is_err());
    }
}

#[test]
fn scoped_calls_do_not_follow_sibling_directories_or_detached_chats() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().to_string_lossy();
    let actual = json!({"cwd":path});
    assert!(operations::require_project(&actual, Some(&path)).is_ok());
    assert!(operations::require_project(&json!({"cwd":""}), Some(&path)).is_err());
    assert!(operations::require_project(&json!({}), Some(&path)).is_err());
    assert!(operations::require_project(&actual, Some(&format!("{path}-other"))).is_err());
    assert!(operations::require_project(&actual, None).is_ok());
    #[cfg(windows)]
    assert!(operations::require_project(&json!({"cwd":r"\\?\F:\Repo"}), Some("f:/repo/")).is_ok());
    let failed = public_receipt(json!({"status":"failed","error":"project_mismatch"}));
    assert_eq!(failed, json!({"error":"project_mismatch"}));
}

#[test]
fn list_and_read_keep_text_and_turn_ids_but_hide_internal_fields() {
    let thread = json!({"id":"th","name":"review","status":{"type":"active"},"path":"private",
        "turns":[{"id":"turn","status":"inProgress","items":[
            {"type":"userMessage","content":[{"type":"text","text":"check"}]},
            {"type":"commandExecution","command":"private"},
            {"type":"agentMessage","text":"reviewed"}]}]});
    let page = listing(&json!({"data":[thread],"nextCursor":"c"})).unwrap();
    assert_eq!(page["conversations"][0]["threadId"], "th");
    assert_eq!(page["nextCursor"], "c");
    assert!(!page.to_string().contains("private"));
    let reply = conversation("th", json!({"thread":thread})).unwrap();
    assert_eq!(reply["turnId"], "turn");
    assert_eq!(reply["messages"][0]["text"], "check");
    assert_eq!(reply["messages"][1]["role"], "assistant");
    assert!(!reply.to_string().contains("private"));
    assert!(conversation("wrong", json!({"thread":thread})).is_err());
}

#[test]
fn default_model_and_public_receipts_are_bounded() {
    let chosen = catalog_default(&json!({"data":[{"model":"other"},
        {"model":"main","isDefault":true,"defaultReasoningEffort":"high"}]}))
    .unwrap();
    assert_eq!(chosen.model, "main");
    assert!(catalog_default(&json!({"data":[]})).is_err());
    let receipt = public_receipt(
        json!({"status":"steered","turnId":"one","threadId":"two","note":"private"}),
    );
    assert_eq!(
        receipt,
        json!({"status":"steered","turnId":"one","threadId":"two"})
    );
    let failure = public_receipt(json!({"status":"unknown","error":"private","threadId":"th"}));
    assert_eq!(failure, json!({"error":"unknown_outcome","threadId":"th"}));
}
