use super::*;

#[test]
fn mcp_handshake_and_listing_do_not_require_a_connected_engine() {
    let no_engine =
        |_| -> Result<Value> { panic!("metadata must not acquire the GUI client lock") };
    let initialize = http::dispatch(json!({"id":1,"method":"initialize"}), no_engine);
    assert_eq!(initialize["result"]["serverInfo"]["name"], "codex_gui");
    let listing = http::dispatch(json!({"id":2,"method":"tools/list"}), no_engine);
    assert_eq!(listing["result"]["tools"].as_array().unwrap().len(), 17);
    discovery_schema(&listing);
    webhook_schema(&listing);
    for name in ["gui_ssh_profiles", "gui_ssh_execute", "gui_ssh_terminal"] {
        assert!(listing["result"]["tools"]
            .as_array()
            .unwrap()
            .iter()
            .any(|tool| tool["name"] == name));
    }
    assert!(listing["result"]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .any(|tool| tool["name"] == "gui_browser_open"));
    assert!(listing["result"]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .any(|tool| tool["name"] == "gui_browser_finish"));
    assert!(initialize["result"]["instructions"]
        .as_str()
        .unwrap()
        .contains("gui_browser_finish"));
    let failure = http::dispatch(json!({"id":3,"method":"tools/call", "params":{}}), |_| {
        Err(Error::Invalid)
    });
    assert_eq!(failure["result"]["isError"], true);
}

fn discovery_schema(listing: &Value) {
    let discovery = listing["result"]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .find(|entry| entry["name"] == "gui_discovery_document")
        .unwrap();
    assert_eq!(
        discovery["inputSchema"]["required"],
        json!(["action", "threadId", "referenceId"])
    );
    assert_eq!(discovery["inputSchema"]["additionalProperties"], false);
    assert_eq!(discovery["annotations"]["readOnlyHint"], false);
    for (name, readonly) in [("gui_lounge_read", true), ("gui_lounge_send", false)] {
        let tool = listing["result"]["tools"]
            .as_array()
            .unwrap()
            .iter()
            .find(|tool| tool["name"] == name)
            .unwrap();
        assert_eq!(tool["annotations"]["readOnlyHint"], readonly);
        assert_eq!(tool["inputSchema"]["additionalProperties"], false);
        let fields = tool["inputSchema"]["properties"].as_object().unwrap();
        assert!(!fields.contains_key("to") && !fields.contains_key("deviceId"));
    }
}

fn webhook_schema(listing: &Value) {
    let query = listing["result"]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .find(|tool| tool["name"] == "gui_webhook_get_status")
        .unwrap();
    let schema = &query["inputSchema"];
    assert_eq!(query["annotations"]["readOnlyHint"], true);
    assert_eq!(query["annotations"]["destructiveHint"], false);
    assert_eq!(schema["additionalProperties"], false);
    assert_eq!(schema["required"], json!(["threadId", "referenceId"]));
    assert_eq!(schema["properties"]["messageIds"]["maxItems"], 200);
    assert_eq!(schema["properties"]["messageIds"]["uniqueItems"], true);
    assert_eq!(schema["properties"]["offset"]["minimum"], 0);
    assert!(schema["properties"].get("handled").is_none());
    let webhook = listing["result"]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .find(|tool| tool["name"] == "gui_webhook_set_status")
        .unwrap();
    let schema = &webhook["inputSchema"];
    assert_eq!(webhook["annotations"]["readOnlyHint"], false);
    assert_eq!(schema["additionalProperties"], false);
    assert_eq!(
        schema["required"],
        json!(["threadId", "referenceId", "messageIds", "handled"])
    );
    assert_eq!(schema["properties"].as_object().unwrap().len(), 4);
    assert_eq!(schema["properties"]["messageIds"]["maxItems"], 50);
    assert_eq!(schema["properties"]["messageIds"]["uniqueItems"], true);
}
