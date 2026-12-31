use super::*;
use serde_json::json;

fn body() -> Value {
    json!({"client_metadata":{"x-codex-ws-stream-request-start-ms":"1798297356203"},"input":[]})
}

fn opening() -> Value {
    json!({"type":"response.output_item.added","output_index":1,"item":{
        "type":"function_call","id":"fc_1","call_id":"call_1","name":"fixture","arguments":""
    }})
}

fn marker() -> Value {
    json!({"type":"response.output_item.interrupted","output_index":1,"item_id":"fc_1"})
}

#[test]
fn an_interrupted_local_function_allows_only_a_stop_and_only_with_confirmed_input() {
    let mut progress = Progress::default();
    progress.observe(&opening(), false, false);
    progress.observe(
        &json!({"type":FUNCTION_DELTA,"output_index":1,"item_id":"fc_1","delta":"{"}),
        false,
        true,
    );
    assert!(!progress.can_stop(&body()));
    progress.observe(&marker(), false, true);
    assert!(progress.can_stop(&body()));
    assert!(!progress.can_continue());
    assert!(!progress.can_restart());
    let mut pending = body();
    pending["input"] = json!([{"type":"function_call","call_id":"pending"}]);
    assert!(!progress.can_stop(&pending));
}

#[test]
fn a_marker_never_erases_unknown_activity_or_conflicting_tool_identity() {
    for change in [
        json!({"output_index":0}),
        json!({"item_id":"fc_2"}),
        json!({"item":{"id":"fc_2"}}),
        json!({"call_id":"call_2"}),
        json!({"item":{"call_id":"call_2"}}),
        json!({"item":{"type":"custom_tool_call"}}),
        json!({"item":{"status":"completed"}}),
        json!({"item":{"error":{"code":"failed"}}}),
        json!({"error":{"code":"failed"}}),
        json!({"response":{"output":[{"type":"mcp_call"}]}}),
    ] {
        let mut progress = Progress::default();
        progress.observe(&opening(), false, false);
        let mut invalid = marker();
        invalid
            .as_object_mut()
            .unwrap()
            .extend(change.as_object().unwrap().clone());
        progress.observe(&invalid, false, true);
        progress.observe(&marker(), false, true);
        assert!(!progress.can_stop(&body()), "{invalid}");
    }
    for kind in ["mcp_call", "computer_call", "web_search_call"] {
        let mut progress = Progress::default();
        let mut item = opening();
        item["item"]["type"] = kind.into();
        progress.observe(&item, false, false);
        progress.observe(&marker(), false, true);
        assert!(!progress.can_stop(&body()));
    }
}

#[test]
fn a_discard_requires_an_item_reference_even_after_acceptance() {
    for (event, safe) in [
        (json!({}), false),
        (json!({"output_index":1}), true),
        (json!({"item_id":"fc_1"}), true),
        (
            json!({"item":{"id":"fc_1","call_id":"call_1","status":"interrupted"}}),
            true,
        ),
    ] {
        let mut progress = Progress::default();
        progress.observe(&opening(), false, false);
        let mut marker = event;
        marker["type"] = "response.output_item.interrupted".into();
        progress.observe(&marker, false, true);
        assert_eq!(progress.can_stop(&body()), safe, "{marker}");
    }
}

#[test]
fn a_discard_does_not_authorize_conflicting_argument_deltas() {
    for change in [
        json!({"call_id":"different"}),
        json!({"response":{"error":{"code":"failed"}}}),
        json!({"output":[{"type":"function_call"}]}),
    ] {
        let mut progress = Progress::default();
        progress.observe(&opening(), false, false);
        let mut delta =
            json!({"type":FUNCTION_DELTA,"output_index":1,"item_id":"fc_1","delta":"{"});
        delta
            .as_object_mut()
            .unwrap()
            .extend(change.as_object().unwrap().clone());
        progress.observe(&delta, false, true);
        progress.observe(&marker(), false, true);
        assert!(!progress.can_stop(&body()), "{delta}");
    }
}

#[test]
fn trailing_metadata_must_not_supply_a_new_action_or_an_error() {
    for event in [
        json!({"type":"response.metadata","error":{"code":"failed"}}),
        json!({"type":"response.metadata","response":{"output":[{"type":"function_call"}]}}),
        json!({"type":"responsesapi.websocket_timing","item":{"type":"mcp_call"}}),
        json!({"type":"responsesapi.websocket_timing","output":[{"type":"mcp_call"}]}),
        json!({"type":FUNCTION_DELTA,"output_index":1,"item_id":"fc_1","delta":"}"}),
    ] {
        let mut progress = Progress::default();
        progress.observe(&opening(), false, false);
        progress.observe(&marker(), false, true);
        progress.observe(&event, false, true);
        assert!(!progress.can_stop(&body()), "{event}");
    }
}
