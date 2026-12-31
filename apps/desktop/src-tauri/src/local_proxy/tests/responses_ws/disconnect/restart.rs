use super::*;

fn close_service(socket: &mut Upstream, code: u16) {
    socket
        .close(Some(CloseFrame {
            code: CloseCode::from(code),
            reason: "private-close-text".into(),
        }))
        .unwrap();
}

fn tool_result() -> Value {
    json!([
        {"type":"function_call_output","call_id":"call_1","output":"done"},
        {"type":"message","role":"developer","content":[{"type":"input_text",
            "text":"<current_time_reminder>It is 2026-12-25 17:27:50 UTC.</current_time_reminder>"}]},
        {"type":"message","role":"developer","content":[{"type":"input_text",
            "text":"<command_sessions>running 41286 98917</command_sessions>"}]}
    ])
}

fn confirmed_input() -> Vec<Value> {
    let mut input = question().as_array().unwrap().clone();
    input.push(events(1, true)[1]["item"].clone());
    input.extend_from_slice(tool_result().as_array().unwrap());
    input
}

// The same seven opening events can lead to different recovery decisions.
fn open_after_reasoning(socket: &mut Upstream, client: &mut Downstream, item: Value) -> Value {
    let mut opening = text_events(2, &[]);
    opening.truncate(7);
    opening[6]["item"] = item;
    for event in &opening {
        send(socket, event.clone());
        assert_eq!(&read(client), event);
    }
    opening[5]["item"].take()
}

#[test]
fn service_restart_after_tool_and_cli_status_continues_without_repeating_the_action() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let server = Server::http("127.0.0.1:0").unwrap();
    let fixture = GuiRuntimeFixture::new(&server);
    configure(&fixture);
    let mut client = connect(&fixture.base_url, GUI_TOKEN).unwrap();
    send(&mut client, create(None, question()));
    let mut socket = accept(&server, "sk-upstream");
    read(&mut socket);
    for event in events(1, true) {
        send(&mut socket, event.clone());
        assert_eq!(read(&mut client), event);
    }
    send(&mut client, create(Some("resp_1"), tool_result()));
    assert_eq!(read(&mut socket)["input"], tool_result());
    let reasoning = open_after_reasoning(
        &mut socket,
        &mut client,
        json!({"type":"reasoning","id":"rs_pending","summary":[]}),
    );
    close_service(&mut socket, 1012);
    let mut next = reconnect(&server, &mut client);
    let restored = read(&mut next);
    assert!(restored.get("previous_response_id").is_none());
    let mut expected = confirmed_input();
    expected.push(reasoning);
    assert_eq!(restored["input"], Value::Array(expected));
    assert!(restored["instructions"]
        .as_str()
        .unwrap()
        .contains("command sessions"));
    finish_continuation(&mut next, &mut client, 3, 2);
    send(&mut client, create(Some("resp_3"), follow_up()));
    assert_eq!(read(&mut next)["input"], follow_up());
    finish(&mut next, &mut client, 4);
    let log = fs::read_to_string(diagnostic_log_path(fixture.app.handle()).unwrap()).unwrap();
    assert_eq!(log.matches("responses_recovery_scheduled").count(), 1);
    assert!(log.contains("responses_recovery_completed"));
    assert!(!log.contains("private-close-text"));
}

#[test]
fn unconfirmed_requests_report_only_safe_reasons_before_and_after_stream_start() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let server = Server::http("127.0.0.1:0").unwrap();
    let fixture = GuiRuntimeFixture::new(&server);
    configure(&fixture);
    for (count, code, reason) in [
        (0, 1012, "service_restart"),
        (1, 1012, "service_restart"),
        (2, 1013, "try_later"),
        (2, 1008, "connection_closed"),
    ] {
        let mut client = connect(&fixture.base_url, GUI_TOKEN).unwrap();
        send(&mut client, create(None, question()));
        let mut socket = accept(&server, "sk-upstream");
        read(&mut socket);
        for event in events(1, true).into_iter().take(count) {
            send(&mut socket, event.clone());
            assert_eq!(read(&mut client), event);
        }
        close_service(&mut socket, code);
        let failure = read(&mut client);
        assert_eq!(failure["status"], 400);
        assert_eq!(failure["error"]["code"], "upstream_disconnected");
        assert_eq!(
            failure["error"]["message"],
            "client.proxyWebSocket.interrupted"
        );
        assert_eq!(failure["error"]["proxy_reason"], reason);
        assert!(!failure.to_string().contains("private-close-text"));
    }
    let log = fs::read_to_string(diagnostic_log_path(fixture.app.handle()).unwrap()).unwrap();
    assert!(!log.contains("responses_recovery_scheduled"));
    assert!(!log.contains("private-close-text"));
}

#[test]
fn a_new_tool_opening_overrides_a_previous_result_and_cli_status() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let server = Server::http("127.0.0.1:0").unwrap();
    let fixture = GuiRuntimeFixture::new(&server);
    configure(&fixture);
    let mut client = connect(&fixture.base_url, GUI_TOKEN).unwrap();
    send(&mut client, create(None, Value::Array(confirmed_input())));
    let mut socket = accept(&server, "sk-upstream");
    read(&mut socket);
    open_after_reasoning(
        &mut socket,
        &mut client,
        json!({"type":"function_call","name":"run","call_id":"pending"}),
    );
    close_service(&mut socket, 1012);
    let failure = read(&mut client);
    assert_eq!(failure["error"]["code"], "upstream_disconnected");
    assert_eq!(failure["error"]["proxy_reason"], "service_restart");
    let log = fs::read_to_string(diagnostic_log_path(fixture.app.handle()).unwrap()).unwrap();
    assert!(!log.contains("responses_recovery_scheduled"));
    assert!(log.contains("\"unsafeEvent\":true"));
}

#[test]
fn a_bare_assistant_opening_neither_creates_progress_nor_hides_a_tool_result() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let server = Server::http("127.0.0.1:0").unwrap();
    let fixture = GuiRuntimeFixture::new(&server);
    configure(&fixture);
    for confirmed in [false, true] {
        let mut client = connect(&fixture.base_url, GUI_TOKEN).unwrap();
        let input = if confirmed {
            Value::Array(confirmed_input())
        } else {
            question()
        };
        send(&mut client, create(None, input));
        let mut socket = accept(&server, "sk-upstream");
        read(&mut socket);
        let reasoning = open_after_reasoning(
            &mut socket,
            &mut client,
            json!({"type":"message","id":"msg_empty","role":"assistant","status":"in_progress","content":[]}),
        );
        close_service(&mut socket, 1012);
        if !confirmed {
            assert_eq!(
                read(&mut client)["error"]["proxy_reason"],
                "service_restart"
            );
            continue;
        }
        let mut next = reconnect(&server, &mut client);
        let mut expected = confirmed_input();
        expected.push(reasoning);
        assert_eq!(read(&mut next)["input"], Value::Array(expected));
        finish_continuation(&mut next, &mut client, 3, 2);
    }
}
