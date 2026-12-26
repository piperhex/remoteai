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
