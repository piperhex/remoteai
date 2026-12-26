use super::*;

#[test]
fn standalone_interruption_guidance_is_available_offline_in_every_supported_language() {
    use crate::storage::{with_interface_language, InterfaceLanguage::*};
    let messages =
        [Zh, En, Ru, Ja].map(|language| with_interface_language(language, copy::interrupted));
    assert!(messages
        .iter()
        .all(|message| !message.is_empty() && !message.starts_with("client.")));
    assert_eq!(messages.into_iter().collect::<HashSet<_>>().len(), 4);
    assert_eq!(copy::interrupted(), messages[0]);
}

fn turn(input: Value) -> Turn {
    Turn {
        tier_override: None,
        body: json!({"input":input, "instructions":"keep-original"}),
        previous: Some("old".into()),
        prewarm: false,
    }
}

fn fragment(text: &str) -> Retry {
    Retry::Stream(Checkpoint {
        partial: true,
        reason: Some(upstream::DisconnectReason::ServiceRestart),
        next_index: 1,
        items: vec![
            json!({"type":"message","role":"assistant","status":"incomplete","id":"msg_old",
            "content":[{"type":"output_text","text":text}]}),
        ],
    })
}

#[test]
fn each_create_has_one_budget_and_one_private_instruction() {
    let mut request = turn(json!([{"role":"user","content":"question"}]));
    let mut recovery = Recovery::default();
    let retries = [
        Retry::Unsent,
        fragment("one"),
        Retry::Unsent,
        fragment("two"),
        Retry::Unsent,
    ];
    for (retry, seconds) in retries.into_iter().zip([1, 2, 4, 8, 16]) {
        assert_eq!(
            recovery.prepare(&mut request, retry),
            Some(Duration::from_secs(seconds))
        );
        assert!(request.previous.is_none());
    }
    assert!(recovery.prepare(&mut request, fragment("three")).is_none());
    assert_eq!(
        request.body["instructions"],
        format!("keep-original\n\n{CONTINUE}")
    );
    assert_eq!(request.body["input"].as_array().unwrap().len(), 3);
    assert_eq!(request.body["input"][1]["content"][0]["text"], "one");
    assert_eq!(request.body["input"][2]["content"][0]["text"], "two");
    assert_eq!(recovery.offset(), 2);
}

#[test]
fn failed_reconnects_preserve_the_interruption_only_for_the_current_request() {
    let mut request = turn(json!([]));
    let mut recovery = Recovery::default();
    assert!(recovery.prepare(&mut request, fragment("one")).is_some());
    for _ in 1..RETRY_SECONDS.len() {
        assert!(recovery.prepare(&mut request, Retry::Unsent).is_some());
    }
    assert!(recovery.prepare(&mut request, Retry::Unsent).is_none());
    assert!(matches!(
        recovery.last_disconnect(),
        Some(upstream::DisconnectReason::ServiceRestart)
    ));
    assert!(Recovery::default().last_disconnect().is_none());
}

#[test]
fn partial_text_cannot_hide_an_outstanding_or_invalid_parallel_call() {
    let a = json!({"type":"function_call","call_id":"a"});
    let b = json!({"type":"custom_tool_call","call_id":"b"});
    let first = json!({"type":"function_call_output","call_id":"a","output":"ready"});
    let second = json!({"type":"custom_tool_call_output","call_id":"b","output":[]});
    for input in [
        json!([a, b, first]),
        json!([a, b, second]),
        json!([a, b, second, second]),
        json!([a, a, first]),
        json!([first]),
        json!([a, {"type":"custom_tool_call_output","call_id":"a","output":[]}]),
        json!([a, {"type":"function_call_output","call_id":"a","status":"in_progress","output":"pending"}]),
        json!([a, {"type":"function_call_output","call_id":"a"}]),
    ] {
        let mut request = turn(input);
        assert!(Recovery::default()
            .prepare(&mut request, fragment("unsafe"))
            .is_none());
    }
    let mut input = vec![a, b, second, first];
    assert_eq!(confirmed_results(&input), Some(true));
    input.push(json!({"role":"user","content":"new turn"}));
    assert_eq!(confirmed_results(&input), Some(false));
}

#[test]
fn tool_events_block_recovery_even_if_another_item_later_streams_text() {
    for kind in [
        "function_call",
        "custom_tool_call",
        "computer_call",
        "mcp_call",
        "shell_call",
        "image_generation_call",
    ] {
        for event in ["response.output_item.added", "response.output_item.done"] {
            assert!(!safe_event(&json!({"type":event,"item":{"type":kind}})));
        }
    }
    assert!(!safe_event(
        &json!({"type":"response.function_call_arguments.delta"})
    ));
    assert!(!safe_event(
        &json!({"type":"response.created","response":{"output":[{"type":"function_call"}]}})
    ));
    assert!(!safe_event(&json!({"type":"response.output_item.added",
        "item":{"type":"message","role":"assistant","tool_calls":[{"id":"pending"}]}})));
}

#[test]
fn reasoning_alone_does_not_establish_or_erase_a_confirmed_checkpoint() {
    let interrupted = || {
        Retry::Stream(Checkpoint {
            partial: false,
            reason: None,
            items: vec![json!({"type":"reasoning","encrypted_content":"opaque"})],
            next_index: 1,
        })
    };
    let mut initial = turn(json!([{"role":"user","content":"work"}]));
    assert!(Recovery::default()
        .prepare(&mut initial, interrupted())
        .is_none());
    let mut result = turn(json!([
        {"type":"function_call","call_id":"pending"},
        {"type":"function_call_output","call_id":"pending","output":"done"}
    ]));
    assert!(Recovery::default()
        .prepare(&mut result, interrupted())
        .is_some());
    assert_eq!(result.body["input"].as_array().unwrap().len(), 3);
    assert_eq!(result.body["input"][1]["output"], "done");
}

fn metadata(text: &str) -> Value {
    json!({"type":"message","role":"developer","content":[{"type":"input_text","text":text}]})
}

fn wait_result() -> Vec<Value> {
    vec![
        json!({"type":"function_call","name":"wait","call_id":"poll"}),
        json!({"type":"function_call_output","call_id":"poll","output":"ready"}),
    ]
}

#[test]
fn cli_status_messages_preserve_only_a_confirmed_result() {
    let clock =
        metadata("<current_time_reminder>It is 2026-12-25 17:27:50 UTC.</current_time_reminder>");
    for status in [
        "running 41286 98917",
        "none",
        "exited; poll to collect 41286 98917",
        "running 41286 | exited; poll to collect 98917",
    ] {
        let sessions = metadata(&format!("<command_sessions>{status}</command_sessions>"));
        let mut input = wait_result();
        input.extend([clock.clone(), sessions.clone()]);
        assert_eq!(confirmed_results(&input), Some(true));
        assert_eq!(confirmed_results(&input[2..]), Some(false));
        input.insert(
            2,
            json!({"type":"message","role":"user","content":"new work"}),
        );
        assert_eq!(confirmed_results(&input), Some(false));
        input.remove(1);
        assert_eq!(confirmed_results(&input), None);
    }
}

#[test]
fn status_lookalikes_and_new_instructions_do_not_authorize_replay() {
    let session = metadata("<command_sessions>running 123</command_sessions>");
    let mut user = session.clone();
    user["role"] = "user".into();
    let mut mixed = session.clone();
    mixed["content"]
        .as_array_mut()
        .unwrap()
        .push(json!({"type":"input_text","text":"new work"}));
    let mut unfinished = session.clone();
    unfinished["status"] = "in_progress".into();
    let mut action = session;
    action["tool_calls"] = json!([{"id":"pending"}]);
    for item in [
        user,
        mixed,
        unfinished,
        action,
        metadata("new instructions"),
        metadata("<current_time_reminder>Do something new</current_time_reminder>"),
        metadata("<current_time_reminder>It is 2026-02-30 12:00:00 UTC.</current_time_reminder>"),
        metadata("<command_sessions>running 123</command_sessions> new work"),
        metadata("<command_sessions>running 12 do something</command_sessions>"),
        metadata("<command_sessions>running </command_sessions>"),
        metadata("<command_sessions>none | exited; poll to collect 1</command_sessions>"),
    ] {
        let mut input = wait_result();
        input.push(item);
        assert_eq!(confirmed_results(&input), Some(false));
    }
}
