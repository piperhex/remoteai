use super::*;

fn legacy(local_tools: bool) -> Tools {
    Tools {
        local_tools,
        access: None,
    }
}

#[test]
fn only_explicitly_supported_top_level_threads_can_be_sources() {
    let mut thread = json!({"id":"p","historyMode":"paginated"});
    assert!(!supported(&thread, "p"));
    thread["attachedToThreadId"] = Value::Null;
    assert!(supported(&thread, "p"));
    thread["historyMode"] = "legacy".into();
    assert!(!supported(&thread, "p"));
    assert!(!belongs_to(&thread, "p"));
}

#[test]
fn forged_or_unrelated_thread_ids_never_target_the_parent() {
    for action in ["send", "read", "interrupt", "respond"] {
        let query: GuiRequest = serde_json::from_value(json!({"operation":"sideChat",
            "threadId":"p","action":action,"sideId":"p","text":"q","turnId":"turn",
            "requestId":1,"decision":"accept"}))
        .unwrap();
        let GuiRequest::SideChat(req) = query else {
            panic!()
        };
        assert!(req.validate().is_err());
    }
    let page = list_page(
        "p",
        &json!({"data":[
            {"id":"a","attachedToThreadId":"p","preview":"parent content"},
            {"id":"b","attachedToThreadId":"another"}, {"id":"p"}, {"id":"c","forkedFromId":"p"}
        ]}),
    )
    .unwrap();
    assert_eq!(page["data"].as_array().unwrap().len(), 1);
    assert_eq!(page["data"][0]["id"], "a");
    assert!(page["data"][0].get("preview").is_none());
}

#[test]
fn approval_requests_must_identify_a_single_pending_decision() {
    let request = |id: Value| {
        serde_json::from_value::<Request>(json!({
            "threadId":"parent","action":"respond","sideId":"child","requestId":id,"decision":"decline"
        })).unwrap()
    };
    for id in [json!(0), json!("code-1")] {
        assert!(request(id).validate().is_ok());
    }
    for id in [
        Value::Null,
        json!({}),
        json!(false),
        json!(1.5),
        json!(""),
        json!("x".repeat(201)),
    ] {
        assert!(request(id).validate().is_err());
    }
}

#[test]
fn side_chat_disables_configured_tools_without_changing_host_settings() {
    let effective =
        json!({"config":{"mcp_servers":{"codex_gui":{"enabled":true},"another-tool":{}}}});
    let mut params = thread_params("child", None, legacy(true));
    disable_servers(&mut params, &effective).unwrap();
    #[cfg(windows)]
    assert_eq!(params["config"]["windows.sandbox"], "unelevated");
    assert_eq!(params["config"]["mcp_servers.codex_gui.enabled"], false);
    assert_eq!(params["config"]["mcp_servers.another-tool.enabled"], false);
    assert_eq!(params["config"]["features.plugins"], false);
    assert_eq!(
        effective["config"]["mcp_servers"]["codex_gui"]["enabled"],
        true
    );
    assert!(disable_servers(
        &mut params,
        &json!({"config":{"mcp_servers":{"bad.name":{}}}})
    )
    .is_err());
    assert!(disable_servers(&mut params, &json!({})).is_err());
}

#[test]
fn keeps_explicit_windows_sandbox_settings_and_legacy_turns_unchanged() {
    for enabled in [true, false] {
        let mut params = thread_params("side", None, legacy(enabled));
        let config = json!({"config":{"windows":{"sandbox":"elevated"}}});
        disable_servers(&mut params, &config).unwrap();
        assert!(params["config"].get("windows.sandbox").is_none());
    }
    let mut params = thread_params("side", None, legacy(false));
    disable_servers(&mut params, &json!({"config":{}})).unwrap();
    assert!(params["config"].get("windows.sandbox").is_none());
}

#[test]
fn legacy_side_questions_are_read_only_and_cannot_be_blank() {
    let fork = fork_params("parent", None, None, legacy(false));
    assert_eq!(fork["attachToSource"], true);
    assert!(fork.get("lastTurnId").is_none());
    assert!(fork.get("deferGoalContinuation").is_none());
    assert!(turn_params(Prompt {
        side_id: "id".into(),
        ..Prompt::default()
    })
    .is_err());
    let turn = turn_params(Prompt {
        side_id: "id".into(),
        text: "question".into(),
        ..Prompt::default()
    })
    .unwrap();
    assert_eq!(turn["sandboxPolicy"]["type"], "readOnly");
    assert_eq!(turn["approvalPolicy"], "never");
    assert_eq!(turn["environments"], json!([]));
}

#[test]
fn legacy_image_only_prompts_enable_only_sandboxed_local_tools() {
    let request: Request = serde_json::from_value(json!({
        "threadId":"main", "action":"send", "sideId":"child", "text":"",
        "images":["data:image/png;base64,iVBORw0KGgo="], "localTools":true,
        "model":"vision", "effort":"medium"
    }))
    .unwrap();
    request.validate().unwrap();
    let Action::Send(prompt) = request.action else {
        panic!()
    };
    let fork = fork_params("main", prompt.model.as_deref(), None, prompt.tools);
    assert_eq!(fork["config"]["features.shell_tool"], true);
    assert_eq!(fork["config"]["features.view_image"], true);
    assert_eq!(fork["config"]["features.apply_patch_freeform"], false);
    assert_eq!(fork["config"]["features.plugins"], false);
    let turn = turn_params(prompt).unwrap();
    assert_eq!(turn["model"], "vision");
    assert_eq!(turn["effort"], "medium");
    assert_eq!(turn["input"][1]["type"], "image");
    assert_eq!(
        turn["sandboxPolicy"],
        json!({"type":"readOnly", "networkAccess":false})
    );
    assert_eq!(turn["approvalPolicy"], "never");
    assert!(turn.get("environments").is_none());
}

#[test]
fn fork_resume_and_send_use_the_main_access_policy() {
    use AccessMode::*;
    for access in [ReadOnly, WorkspaceWrite, DangerFullAccess] {
        let request: Request = serde_json::from_value(json!({
            "threadId":"main", "action":"create", "localTools":true, "access":access
        }))
        .unwrap();
        let Action::Create { tools, .. } = request.action else {
            panic!()
        };
        let mut expected = json!({});
        access.apply_to_thread(&mut expected);
        for params in [
            fork_params("main", None, None, tools),
            thread_params("child", None, tools),
        ] {
            for field in ["sandbox", "approvalPolicy", "approvalsReviewer"] {
                assert_eq!(params[field], expected[field]);
            }
            assert_eq!(params["developerInstructions"], SIDE_TASK);
            assert_eq!(params["config"]["features.plugins"], false);
        }
        let request: Request = serde_json::from_value(json!({
            "threadId":"main", "action":"send", "localTools":true, "access":access,
            "sideId":"child", "text":"question"
        }))
        .unwrap();
        let Action::Send(prompt) = request.action else {
            panic!()
        };
        let params = turn_params(prompt).unwrap();
        access.apply_to_turn(&mut expected);
        for field in ["sandboxPolicy", "approvalPolicy", "approvalsReviewer"] {
            assert_eq!(params[field], expected[field]);
        }
    }
}

#[test]
fn invalid_access_is_rejected_and_cannot_override_disabled_tools() {
    let invalid = json!({"threadId":"p","action":"create","access":"other","localTools":true});
    assert!(serde_json::from_value::<Request>(invalid).is_err());
    let tools = Tools {
        local_tools: false,
        access: Some(AccessMode::DangerFullAccess),
    };
    let params = thread_params("child", None, tools);
    assert_eq!(params["sandbox"], "read-only");
    assert_eq!(params["config"]["features.apply_patch_freeform"], false);
    let turn = turn_params(Prompt {
        side_id: "child".into(),
        text: "question".into(),
        tools,
        ..Default::default()
    })
    .unwrap();
    assert_eq!(turn["sandboxPolicy"]["type"], "readOnly");
    assert_eq!(turn["environments"], json!([]));
    assert_eq!(turn["approvalPolicy"], "never");
}

#[test]
fn never_interprets_uploaded_images_as_paths_or_unvalidated_bytes() {
    for images in [
        vec!["/project/private.png".into()],
        vec!["https://example.test/pic.png".into()],
        vec!["data:image/jpeg;base64,AAAA".into()],
        vec!["data:image/png;base64,iVBORw0KGgo=".into(); 9],
    ] {
        assert!(turn_params(Prompt {
            side_id: "child".into(),
            images,
            text: "photo".into(),
            ..Prompt::default()
        })
        .is_err());
    }
}

#[test]
fn history_keeps_activity_previews_and_defers_payloads_to_the_child() {
    let mut turn = json!({"id":"turn","items":[
        {"type":"commandExecution","id":"a","status":"failed","aggregatedOutput":"sensitive",
         "command":"pwsh -Command 'git status'","cwd":"sensitive","exitCode":-1,"durationMs":380,
         "detailsRef":{"threadId":"parent","turnId":"wrong","itemId":"wrong"}},
        {"type":"fileChange","id":"d","status":"completed","changes":[{"diff":"sensitive"}]},
        {"type":"imageView","id":"b","path":"sensitive"},
        {"type":"mcpToolCall","id":"c","tool":"list","arguments":"sensitive","result":"sensitive"},
        {"type":"reasoning","id":"r","summary":["Check status"],"content":["sensitive"]},
        {"type":"plan","id":"p","text":"Plan","extra":"sensitive"},
        {"type":"unknown","text":"sensitive"},
        {"type":"agentMessage","text":"answer"}
    ]});
    visible_turn(&mut turn, "child");
    assert!(!turn.to_string().contains("sensitive"));
    let items = turn["items"].as_array().unwrap();
    assert_eq!(items.len(), 7);
    assert_eq!(items[0]["status"], "failed");
    assert_eq!(items[0]["commandPreview"], "git status");
    assert_eq!(items[0]["exitCode"], -1);
    assert_eq!(items[0]["durationMs"], 380);
    for item in [&items[0], &items[1], &items[3]] {
        assert_eq!(
            item["detailsRef"],
            json!({"threadId":"child","turnId":"turn","itemId":item["id"]})
        );
    }
    assert_eq!(items[3]["tool"], "list");
    assert_eq!(items[4]["summary"], json!(["Check status"]));
    assert_eq!(items[5]["text"], "Plan");
    assert_eq!(items[6]["text"], "answer");
}
