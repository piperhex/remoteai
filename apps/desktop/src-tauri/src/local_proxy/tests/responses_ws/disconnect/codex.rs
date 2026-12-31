//! Wire-level behavior for Codex creates. Generic WebSocket clients keep
//! their existing interruption contract, covered by the restart fixtures.
use super::*;
use crate::error_logs::{export_errors, ErrorLogSource};

fn codex(input: Value) -> Value {
    let mut request = create(None, input);
    request["client_metadata"] = json!({"x-codex-ws-stream-request-start-ms":"1798277807000"});
    request
}

fn opening() -> Vec<Value> {
    vec![
        events(1, false)[0].clone(),
        json!({"type":"response.output_item.added","output_index":0,
            "item":{"type":"function_call","id":"fc_1","name":"fixture_check",
            "call_id":"call_1","arguments":"","status":"in_progress"}}),
        json!({"type":"response.function_call_arguments.delta",
            "item_id":"fc_1","output_index":0,"delta":"{"}),
    ]
}

fn relay(socket: &mut Upstream, client: &mut Downstream, event: Value) {
    send(socket, event.clone());
    assert_eq!(read(client), event);
}

fn wait_for_relay_completion() {
    // Terminal frames reach the client before the relay queues errors and drops its request guard.
    let start = Instant::now();
    while proxy_sessions().lock().unwrap()["fixture-thread"].active_requests != 0 {
        assert!(start.elapsed() < TIMEOUT, "proxy relay did not finish");
        thread::sleep(Duration::from_millis(5));
    }
}

fn close_service(socket: &mut Upstream, code: CloseCode) {
    socket
        .close(Some(CloseFrame {
            code,
            reason: "private-close-text".into(),
        }))
        .unwrap();
}

fn assert_close(client: &mut Downstream, expected: CloseCode) {
    let Message::Close(Some(close)) = client.read().unwrap() else {
        panic!("the CLI needs a close frame to select its next transport")
    };
    assert_eq!(close.code, expected);
    assert!(close.reason.is_empty());
}

#[test]
fn a_raw_reset_requires_visible_progress_before_codex_can_retry() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let server = Server::http("127.0.0.1:0").unwrap();
    let fixture = GuiRuntimeFixture::new(&server);
    configure(&fixture);
    for started in [false, true] {
        let mut client = connect(&fixture.base_url, GUI_TOKEN).unwrap();
        send(&mut client, codex(question()));
        let mut socket = accept(&server, "sk-upstream");
        read(&mut socket);
        if started {
            for event in opening() {
                relay(&mut socket, &mut client, event);
            }
        }
        drop(socket);
        if started {
            assert_close(&mut client, CloseCode::Error);
        } else {
            assert_eq!(read(&mut client)["error"]["code"], "upstream_disconnected");
        }
    }
}

#[test]
fn codex_gets_one_sanitized_close_and_controls_retries_on_both_listeners() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let server = Server::http("127.0.0.1:0").unwrap();
    let fixture = GuiRuntimeFixture::new(&server);
    let local = configure(&fixture);
    crate::error_logs::setup(fixture.app.handle()).unwrap();
    for address in [&fixture.base_url, &local] {
        for (count, code) in [
            (0, CloseCode::Restart),
            (1, CloseCode::Again),
            (3, CloseCode::Restart),
        ] {
            let mut client = connect(address, GUI_TOKEN).unwrap();
            send(&mut client, codex(question()));
            let mut socket = accept(&server, "sk-upstream");
            read(&mut socket);
            for event in opening().into_iter().take(count) {
                relay(&mut socket, &mut client, event);
            }
            close_service(&mut socket, code);
            assert_close(&mut client, code);
        }
    }
    assert!(server
        .recv_timeout(Duration::from_millis(350))
        .unwrap()
        .is_none());
    wait_for_relay_completion();
    assert!(export_errors(ErrorLogSource::Proxy)
        .unwrap()
        .entries
        .is_empty());
    let log = fs::read_to_string(diagnostic_log_path(fixture.app.handle()).unwrap()).unwrap();
    assert_eq!(log.matches("responses_cli_retry").count(), 6);
    assert!(!log.contains("private-close-text"));
    assert!(!log.contains("responses_recovery_scheduled"));
}

fn expired() -> Value {
    json!({"type":"error", "status":400, "headers":{"retry-after":"2"},
        "error":{"code":"websocket_connection_limit_reached","message":"expired"}})
}

#[test]
fn expiry_is_forwarded_after_metadata_without_masking_real_errors_or_replaying() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let server = Server::http("127.0.0.1:0").unwrap();
    let fixture = GuiRuntimeFixture::new(&server);
    configure(&fixture);
    let app = fixture.app.handle();
    crate::error_logs::setup(app).unwrap();
    for (count, status) in [(0, 400), (0, 429), (2, 400), (4, 400)] {
        let mut client = connect(&fixture.base_url, GUI_TOKEN).unwrap();
        send(&mut client, codex(question()));
        let mut socket = accept(&server, "sk-upstream");
        assert_eq!(read(&mut socket)["input"], question());
        if count == 0 && status == 400 {
            verify_active_request(&fixture);
        }
        for event in text_events(1, &[]).into_iter().take(count) {
            relay(&mut socket, &mut client, event);
        }
        let mut event = expired();
        event["status"] = status.into();
        relay(&mut socket, &mut client, event);
    }
    let mut client = connect(&fixture.base_url, GUI_TOKEN).unwrap();
    send(&mut client, codex(question()));
    let mut socket = accept(&server, "sk-upstream");
    read(&mut socket);
    let mut invalid = expired();
    invalid["error"]["code"] = "invalid_input".into();
    relay(&mut socket, &mut client, invalid);
    assert!(server
        .recv_timeout(Duration::from_millis(250))
        .unwrap()
        .is_none());
    wait_for_relay_completion();
    let errors = export_errors(ErrorLogSource::Proxy).unwrap();
    assert_eq!(errors.total, 1);
    assert_eq!(errors.entries[0].message, "expired");
    let log = fs::read_to_string(diagnostic_log_path(app).unwrap()).unwrap();
    assert_eq!(log.matches("responses_cli_retry").count(), 4);
    assert!(log.contains("websocket_connection_limit_reached"));
}

fn blocked_case(case: &str) -> (Value, Vec<Value>) {
    let input = if case == "pending" {
        json!([events(1, true)[1]["item"]])
    } else {
        question()
    };
    let mut request = codex(input);
    let mut frames = opening();
    match case {
        "completed" | "expired" => frames.push(events(1, true)[1].clone()),
        "hosted" => frames[1]["item"]["type"] = "mcp_call".into(),
        "mismatched" => frames[2]["item_id"] = "other".into(),
        "unknown" => frames.insert(1, json!({"type":"unknown_event"})),
        "invalid-stamp" => {
            request["client_metadata"]["x-codex-ws-stream-request-start-ms"] = "bad".into()
        }
        _ => {}
    }
    (request, frames)
}

#[test]
fn codex_cannot_replay_pending_actions_or_policy_failures() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let server = Server::http("127.0.0.1:0").unwrap();
    let fixture = GuiRuntimeFixture::new(&server);
    let local = configure(&fixture);
    for case in [
        "completed",
        "hosted",
        "mismatched",
        "pending",
        "policy",
        "expired",
        "unknown",
        "invalid-stamp",
    ] {
        let mut client = connect(&local, GUI_TOKEN).unwrap();
        let (request, frames) = blocked_case(case);
        send(&mut client, request);
        let mut socket = accept(&server, "sk-upstream");
        read(&mut socket);
        for event in frames {
            relay(&mut socket, &mut client, event);
        }
        match case {
            "expired" => send(&mut socket, expired()),
            "policy" => close_service(&mut socket, CloseCode::Policy),
            _ => close_service(&mut socket, CloseCode::Restart),
        }
        let failure = read(&mut client);
        assert_eq!(failure["error"]["code"], "upstream_disconnected", "{case}");
        assert_eq!(failure["status"], 400);
    }
    let log = fs::read_to_string(diagnostic_log_path(fixture.app.handle()).unwrap()).unwrap();
    assert!(!log.contains("responses_cli_retry"));
    assert!(!log.contains("responses_recovery_scheduled"));
}

#[test]
fn expiry_during_a_partial_text_continuation_never_restarts_the_original_create() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let server = Server::http("127.0.0.1:0").unwrap();
    let fixture = GuiRuntimeFixture::new(&server);
    configure(&fixture);
    let mut client = connect(&fixture.base_url, GUI_TOKEN).unwrap();
    send(&mut client, codex(question()));
    let mut socket = accept(&server, "sk-upstream");
    read(&mut socket);
    interrupt_text(&mut socket, &mut client);
    assert_eq!(read(&mut client)["item"]["status"], "incomplete");
    let mut next = reconnect(&server, &mut client);
    assert!(read(&mut next)["input"]
        .to_string()
        .contains("private-fragment"));
    send(&mut next, expired());
    assert_eq!(read(&mut client)["error"]["code"], "upstream_disconnected");
    let log = fs::read_to_string(diagnostic_log_path(fixture.app.handle()).unwrap()).unwrap();
    assert_eq!(log.matches("responses_recovery_scheduled").count(), 1);
    assert!(!log.contains("responses_cli_retry"));
}
