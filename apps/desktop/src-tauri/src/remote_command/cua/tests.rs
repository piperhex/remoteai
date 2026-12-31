use super::*;
use crate::remote_command::protocol::ToolRequest;
use serde_json::json;

const DEVICE: &str = "df73d734-9cda-43ba-9e27-9d496af3fd05";

fn args(name: &str, arguments: Value) -> Value {
    json!({"deviceId":DEVICE,"tool":name,"arguments":arguments})
}

fn call(tool: &str, arguments: Value) -> Call {
    Call::parse(args(tool, arguments)).unwrap()
}

#[tokio::test]
async fn changing_or_disabling_the_home_ends_the_live_grant() {
    let root = tempfile::tempdir().unwrap();
    let mut record = state::Record {
        home: root.path().join("home"),
        enabled: true,
        token: "initial".into(),
    };
    state::save(root.path(), &record).unwrap();
    let access = Arc::new(Access {
        root: root.path().to_owned(),
        home: state::home_id(&record.home),
        token: record.token.clone(),
    });
    assert!(access.allowed());
    record.token = "replacement".into();
    state::save(root.path(), &record).unwrap();
    tokio::time::timeout(Duration::from_secs(3), access.revoked())
        .await
        .unwrap();
    record.enabled = false;
    record.token = access.token.clone();
    state::save(root.path(), &record).unwrap();
    assert!(!access.allowed());
}

#[test]
fn only_the_viewed_window_or_desktop_can_receive_input() {
    let mut view = view::View::default();
    let window = call("get_window_state", json!({"pid":22,"window_id":11}));
    let token = call("click", json!({"element_token":"s00000001:2"}));
    let point = call("click", json!({"pid":22,"window_id":11,"x":12,"y":18}));
    let desktop = call(
        "click",
        json!({"target":{"kind":"desktop","display_id":"primary"},"x":12,"y":18}),
    );
    let state = json!({"pid":22,"window_id":11,"snapshot_id":"s00000001"});
    let image = json!({"type":"image","mimeType":"image/png","data":"base64"});
    let result = json!({"content":[image],"structuredContent":state});
    assert!(!view.allows(&token));
    view.observe(&call("get_accessibility_tree", json!({})), &result);
    assert!(!view.allows(&token));
    view.observe(&window, &result);
    assert!(view.allows(&token));
    assert!(view.allows(&point));
    assert!(!view.allows(&desktop));
    for wrong in [
        json!({"element_token":"s00000001:1","pid":23}),
        json!({"pid":22,"window_id":12,"x":12,"y":18}),
        json!({"pid":22,"window_id":11,"scope":"desktop"}),
        json!({"pid":22,"window_id":11,"target":{"kind":"window","pid":22,"window_id":12}}),
        json!({"pid":22}),
        json!({"element_token":"s00000002:2"}),
    ] {
        assert!(!view.allows(&call("click", wrong)));
    }
    view.observe(&window, &json!({"content":[],"structuredContent":state}));
    assert!(view.allows(&token));
    assert!(!view.allows(&point));
    view.observe(
        &call(
            "get_window_state",
            json!({"pid":22,"window_id":11,"include_accessibility_tree":false}),
        ),
        &json!({"content":[image],"structuredContent":{"pid":22,"window_id":11}}),
    );
    assert!(view.allows(&token));
    assert!(view.allows(&point));
    view.observe(
        &call(
            "get_window_state",
            json!({"pid":22,"window_id":11,"display_only":true}),
        ),
        &result,
    );
    assert!(!view.allows(&point));
    view.observe(&call("get_desktop_state", json!({})), &result);
    assert!(view.allows(&desktop));
    assert!(!view.allows(&point));
    assert!(!view.allows(&token));
    view.observe(&window, &json!({"isError":true}));
    assert!(!view.allows(&desktop));
}

#[test]
fn steps_cannot_retarget_and_the_observation_advances_tokens() {
    let mut view = view::View::default();
    let window = call("get_window_state", json!({"pid":22,"window_id":11}));
    let state = json!({"pid":22,"window_id":11,"snapshot_id":"s00000001"});
    view.observe(&window, &json!({"content":[],"structuredContent":state}));
    let good = json!({"pid":22,"window_id":11,"observe":{},
        "steps":[{"tool":"click","args":{"element_token":"s00000001:3"},"wait_for":{},"expect":[{}]}]});
    let batch = call("run_steps", good.clone());
    assert!(view.allows(&batch));
    for field in [
        "/steps/0/args",
        "/steps/0/wait_for",
        "/steps/0/expect/0",
        "/observe",
    ] {
        for mismatch in [
            json!({"pid":23}),
            json!({"window_id":12}),
            json!({"app":"other"}),
            json!({"scope":"desktop"}),
        ] {
            let mut changed = good.clone();
            *changed.pointer_mut(field).unwrap() = mismatch;
            assert!(!view.allows(&call("run_steps", changed)));
        }
    }
    view.observe(
        &batch,
        &json!({"structuredContent":{"observation":{"ok":true,
        "state":{"pid":22,"window_id":11,"snapshot_id":"s00000002"}}}}),
    );
    assert!(!view.allows(&batch));
    assert!(view.allows(&call("click", json!({"element_token":"s00000002:3"}))));
    view.observe(&call("end_session", json!({})), &json!({}));
    assert!(!view.allows(&call("click", json!({"element_token":"s00000002:3"}))));
}

#[test]
fn explicit_target_and_typed_desktop_actions_only() {
    let call = Call::parse(json!({"deviceId":DEVICE,"tool":"list_windows"})).unwrap();
    assert_eq!(call.arguments, json!({}));
    for bad in [
        json!({"tool":"list_apps"}),
        json!({"deviceId":null,"tool":"list_apps"}),
        json!({"deviceId":"Office","tool":"list_apps"}),
        json!({"deviceId":Uuid::nil(),"tool":"list_apps"}),
        json!({"deviceId":DEVICE.to_uppercase(),"tool":"list_apps"}),
        json!({"deviceId":DEVICE,"tool":"list_apps","session":"other"}),
        args("get_window_state", json!({"deviceId":DEVICE})),
        args(
            "get_desktop_state",
            json!({"screenshot_out_file":"out.png"}),
        ),
        args("check_permissions", json!({"prompt":true})),
        args("click", json!({"debug_image_out":"click.png"})),
        args("get_session_state", json!({"session":"private"})),
        args(
            "launch_app",
            json!({"launch_path":"editor","additional_arguments":["--run"]}),
        ),
        args("list_tools", json!({"tool":"run_script"})),
        args("type_text", json!(null)),
        args("type_text", json!({"text":"x".repeat(25 * 1024)})),
    ] {
        assert!(Call::parse(bad).is_err());
    }
    for name in [
        "run_script",
        "set_config",
        "escalate_session",
        "clipboard_read",
        "browser_click",
        "remote_execute",
        "install_extension",
        "start_recording",
        "shell",
        "kill_app",
    ] {
        assert!(Call::parse(args(name, json!({}))).is_err(), "{name}");
    }
}

#[test]
fn batches_cannot_escape_the_same_connection_and_capture_policy() {
    for mut batch in [
        json!({"steps":[]}),
        json!({"steps":[{"tool":"run_script","args":{}}]}),
        json!({"steps":[{"tool":"run_steps","args":{"steps":[]}}]}),
        json!({"steps":[{"tool":"click","args":{"session":"elsewhere"}}]}),
        json!({"steps":[{"tool":"click"}],"observe":{"screenshot_out_file":"out.png"}}),
        json!({"steps":[{"tool":"click","args":{"debug_image_out":"out.png"}}]}),
        json!({"steps":[{"tool":"type_text","args":{"deviceId":"other"}}]}),
        json!({"steps":vec![json!({"tool":"click"});33]}),
        json!({"steps":[{"tool":"click"}],"foreground_fallback":true}),
    ] {
        batch["pid"] = json!(12);
        batch["window_id"] = json!(34);
        assert!(Call::parse(args("run_steps", batch)).is_err());
    }
    let good = json!({"pid":12,"window_id":34,"steps":[{"tool":"click","args":{"element_token":"s:4"}},
        {"tool":"type_text","args":{"text":"测试"}}],"observe":{}});
    let call = Call::parse(args("run_steps", good.clone())).unwrap();
    assert!(call.needs_view());
    assert_eq!(call.driver_arguments(), good);
    let check = Call::parse(args("check_permissions", json!({}))).unwrap();
    assert_eq!(check.driver_arguments(), json!({"prompt":false}));
    let capture = Call::parse(args("get_window_state", json!({"max_dimension":720}))).unwrap();
    assert_eq!(capture.driver_arguments(), json!({"max_dimension":720}));
}

#[test]
fn only_the_target_drivers_supported_tools_and_safe_schema_are_returned() {
    let tools = [
        json!({"name":"run_script"}),
        json!({"name":"get_window_state","parameters":{
        "properties":{"pid":{"type":"integer"},"screenshot_out_file":{},"session":{}}}}),
    ];
    let summary = protocol::describe(&tools, &json!({})).unwrap();
    assert_eq!(summary, json!({"tools":["get_window_state"]}));
    let details = protocol::describe(&tools, &json!({"tool":"get_window_state"})).unwrap();
    assert_eq!(
        details["inputSchema"]["properties"],
        json!({"pid":{"type":"integer"}})
    );
    assert!(protocol::describe(&tools, &json!({"tool":"list_apps"})).is_err());
    let definitions: Value = serde_json::from_str(include_str!(
        "../../../resources/remoteai-remote-command/tools.json"
    ))
    .unwrap();
    let tool = definitions["tools"]
        .as_array()
        .unwrap()
        .iter()
        .find(|tool| tool["name"] == TOOL)
        .unwrap();
    assert_eq!(tool["inputSchema"]["required"], json!(["deviceId", "tool"]));
    for name in tool["inputSchema"]["properties"]["tool"]["enum"]
        .as_array()
        .unwrap()
    {
        assert!(name == "list_tools" || protocol::supported(name.as_str().unwrap()));
    }
}

#[test]
fn returns_images_and_driver_failures_without_transport_metadata() {
    let png = "a".repeat(128 * 1024);
    let result = json!({"isError":false,"content":[{"type":"image","mimeType":"image/png","data":png}],
        "structuredContent":{"capture_id":"frame-2"}});
    let mut input = result.clone();
    input["_meta"] = json!({"private":"discard"});
    assert_eq!(protocol::result(input).unwrap(), result);
    let error = json!({"isError":true,"content":[{"type":"text","text":"permission denied"}]});
    assert_eq!(protocol::result(error.clone()).unwrap(), error);
    for bad in [
        json!(false),
        json!(["not an MCP result"]),
        json!({}),
        json!({"content":[{"type":"resource_link","uri":"file:///private"}]}),
        json!({"content":[{"type":"image","mimeType":"image/svg+xml","data":"invalid"}]}),
    ] {
        assert!(protocol::result(bad).is_err());
    }
    assert!(matches!(
        protocol::result(protocol::text(json!("a".repeat(8 * 1024 * 1024)))),
        Err(Failure::TooLarge)
    ));
}

#[test]
fn loopback_and_legacy_shell_requests_are_disjoint() {
    assert_eq!(ROUTE, "/api/v1/remote-cua");
    let request = Request {
        session: Uuid::new_v4(),
        call: Call::parse(args("list_apps", json!({}))).unwrap(),
    };
    assert!(serde_json::from_value::<ToolRequest>(json!(request)).is_err());
    assert!(serde_json::from_value::<Request>(json!(ToolRequest::List)).is_err());
    assert!(serde_json::from_value::<Request>(
        json!({"session":request.session,"call":request.call,
        "identity":{"userId":"another"}})
    )
    .is_err());
}

#[test]
fn errors_have_localized_messages_and_hide_untrusted_peer_details() {
    use crate::storage::{with_interface_language, InterfaceLanguage::*};
    for code in [
        "REMOTE_CUA_DISABLED",
        "REMOTE_CUA_INVALID",
        "REMOTE_CUA_TOO_LARGE",
        "REMOTE_CUA_INSPECT",
        "REMOTE_CONVERSATION_UNSUPPORTED",
        "REMOTE_CONVERSATION_UNAVAILABLE",
        "private peer message",
    ] {
        let messages = [Zh, En, Ru, Ja]
            .map(|language| with_interface_language(language, || failure(code).to_string()));
        assert!(messages
            .iter()
            .all(|message| !message.contains("private peer message")));
        assert_eq!(
            messages
                .into_iter()
                .collect::<std::collections::HashSet<_>>()
                .len(),
            4
        );
    }
}
