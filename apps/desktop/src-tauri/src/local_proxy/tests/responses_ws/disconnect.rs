use super::*;
use tungstenite::protocol::{frame::coding::CloseCode, CloseFrame};

mod codex;
mod restart;

#[test]
fn empty_keepalives_do_not_end_a_response_or_force_a_new_connection() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let server = Server::http("127.0.0.1:0").unwrap();
    let fixture = GuiRuntimeFixture::new(&server);
    let local = configure(&fixture);
    let mut client = connect(&local, GUI_TOKEN).unwrap();
    send(&mut client, create(None, follow_up()));
    let mut socket = accept(&server, "sk-upstream");
    read(&mut socket);
    for event in events(1, false) {
        socket.send(Message::Text(" \r\n".into())).unwrap();
        socket.send(Message::Binary(Default::default())).unwrap();
        send(&mut socket, event.clone());
        assert_eq!(read(&mut client), event);
    }
    socket.send(Message::Text("".into())).unwrap();
    send(&mut client, create(Some("resp_1"), follow_up()));
    assert_eq!(read(&mut socket)["previous_response_id"], "resp_1");
    finish(&mut socket, &mut client, 2);
}

#[test]
fn close_mid_text_resumes_on_a_fresh_socket_and_commits_only_the_new_anchor() {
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
    finish(&mut socket, &mut client, 1);
    let mut turn = create(Some("resp_1"), follow_up());
    turn["instructions"] = "Original instruction".into();
    send(&mut client, turn);
    assert_eq!(read(&mut socket)["previous_response_id"], "resp_1");
    interrupt_text(&mut socket, &mut client);
    let partial = read(&mut client);
    assert_eq!(partial["type"], "response.output_item.done");
    assert_eq!(partial["item"]["status"], "incomplete");
    assert_eq!(partial["item"]["phase"], "final_answer");
    assert_eq!(partial["item"]["content"][0]["text"], "private-fragment");
    let mut next = reconnect(&server, &mut client);
    let rebuilt = read(&mut next);
    assert!(rebuilt.get("previous_response_id").is_none());
    assert!(rebuilt["instructions"]
        .as_str()
        .unwrap()
        .starts_with("Original instruction\n\n"));
    assert_eq!(rebuilt["input"].as_array().unwrap().len(), 5);
    assert_eq!(rebuilt["input"][0], question()[0]);
    assert_eq!(rebuilt["input"][2], follow_up()[0]);
    assert_eq!(rebuilt["input"][3]["type"], "reasoning");
    assert_eq!(rebuilt["input"][4]["role"], "assistant");
    assert_eq!(rebuilt["input"][4]["content"], partial["item"]["content"]);
    assert!(rebuilt["input"][4].get("id").is_none());
    finish_continuation(&mut next, &mut client, 3, 2);
    send(&mut client, create(Some("resp_2"), follow_up()));
    assert_eq!(
        read(&mut client)["error"]["code"],
        "previous_response_not_found"
    );
    assert!(server
        .recv_timeout(Duration::from_millis(150))
        .unwrap()
        .is_none());
    send(&mut client, create(Some("resp_3"), follow_up()));
    let delta = read(&mut next);
    assert!(delta.get("instructions").is_none());
    assert_eq!(delta["previous_response_id"], "resp_3");
    assert_eq!(delta["input"], follow_up());
    finish(&mut next, &mut client, 4);
    let logs = fs::read_to_string(diagnostic_log_path(fixture.app.handle()).unwrap()).unwrap();
    assert!(logs.contains("ws_close_1001"));
    assert!(!logs.contains("private-reason") && !logs.contains("private-fragment"));
}

fn confirm(client: &mut Downstream) {
    assert!(matches!(client.read().unwrap(), Message::Ping(_)));
    client.flush().unwrap();
}

pub(super) fn reconnect(server: &Server, client: &mut Downstream) -> Upstream {
    confirm(client);
    let next = accept(server, "sk-upstream");
    confirm(client);
    next
}

fn finish_continuation(next: &mut Upstream, client: &mut Downstream, n: usize, offset: u64) {
    let mut reply = events(n, false);
    for event in &reply {
        send(next, event.clone());
    }
    reply[1]["output_index"] = offset.into();
    assert_eq!(read(client), reply[1]);
    assert_eq!(read(client), reply[2]);
}

#[test]
fn a_second_stream_break_preserves_both_fragments_without_duplicating_history() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let server = Server::http("127.0.0.1:0").unwrap();
    let fixture = GuiRuntimeFixture::new(&server);
    let local = configure(&fixture);
    let mut client = connect(&local, GUI_TOKEN).unwrap();
    send(&mut client, create(None, question()));
    let mut socket = accept(&server, "sk-upstream");
    read(&mut socket);
    interrupt_text(&mut socket, &mut client);
    assert_eq!(read(&mut client)["output_index"], 1);
    let mut next = reconnect(&server, &mut client);
    let first = read(&mut next);
    send(&mut next, events(3, false)[0].clone());
    send(
        &mut next,
        json!({"type":"response.output_item.added","output_index":0,
        "item":{"id":"msg_3","type":"message","role":"assistant","content":[]}}),
    );
    send(
        &mut next,
        json!({"type":"response.output_text.delta","output_index":0,"item_id":"msg_3",
        "content_index":0,"delta":"other-fragment"}),
    );
    drop(next);
    for kind in ["output_item.added", "output_text.delta", "output_item.done"] {
        let event = read(&mut client);
        assert_eq!(event["type"], format!("response.{kind}"));
        assert_eq!(event["output_index"], 2);
    }
    let mut last = reconnect(&server, &mut client);
    let second = read(&mut last);
    assert_eq!(second["instructions"], first["instructions"]);
    let (fragment, prefix) = second["input"].as_array().unwrap().split_last().unwrap();
    assert_eq!(prefix, first["input"].as_array().unwrap());
    assert_eq!(fragment["content"][0]["text"], "other-fragment");
    finish_continuation(&mut last, &mut client, 4, 3);
    set(&fixture, Scope::Local, false);
    send(&mut client, create(Some("resp_4"), follow_up()));
    let full = http_reply(receive(&server), 5);
    assert_eq!(
        &full["input"].as_array().unwrap()[..4],
        second["input"].as_array().unwrap()
    );
    assert_eq!(full["input"].as_array().unwrap().len(), 6);
    assert!(full.get("instructions").is_none());
    for event in events(5, false) {
        assert_eq!(read(&mut client), event);
    }
}

pub(super) fn text_events(n: usize, fragments: &[&str]) -> Vec<Value> {
    let message = format!("msg_{n}");
    let reasoning = format!("rs_{n}");
    let mut stream = vec![
        json!({"type":"codex.rate_limits"}),
        json!({"type":"codex.response.metadata"}),
        events(n, false)[0].clone(),
        json!({"type":"response.in_progress","response":{"id":format!("resp_{n}"),"output":[]}}),
        json!({"type":"response.output_item.added","output_index":0,
            "item":{"type":"reasoning","id":reasoning,"summary":[]}}),
        json!({"type":"response.output_item.done","output_index":0,
            "item":{"type":"reasoning","id":reasoning,"summary":[],"encrypted_content":"opaque"}}),
        json!({"type":"response.output_item.added","output_index":1,
            "item":{"id":message,"type":"message","role":"assistant","phase":"final_answer","content":[]}}),
        json!({"type":"response.content_part.added","output_index":1,"content_index":0,
            "item_id":message,"part":{"type":"output_text","text":"","annotations":[]}}),
    ];
    stream.extend(fragments.iter().map(|text| {
        json!({"type":"response.output_text.delta","item_id":message,
        "output_index":1,"content_index":0,"delta":text})
    }));
    stream
}

fn interrupt_text(socket: &mut Upstream, client: &mut Downstream) {
    for event in text_events(2, &["private-fragment"]) {
        send(socket, event.clone());
        assert_eq!(read(client), event);
    }
    socket
        .close(Some(CloseFrame {
            code: CloseCode::Away,
            reason: "private-reason".into(),
        }))
        .unwrap();
}

#[test]
fn an_interrupted_handshake_retries_the_original_request_and_queues_creates_until_pong() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let server = Server::http("127.0.0.1:0").unwrap();
    let fixture = GuiRuntimeFixture::new(&server);
    let local = configure(&fixture);
    let mut client = connect(&local, GUI_TOKEN).unwrap();
    let mut request = create(None, question());
    request["instructions"] = "Unchanged".into();
    send(&mut client, request);
    abort_upgrade(&server);
    send(
        &mut client,
        json!({"type":"response.interrupt","response_id":"old"}),
    );
    send(&mut client, create(Some("resp_1"), follow_up()));
    let mut socket = reconnect(&server, &mut client);
    let frame = read(&mut socket);
    assert!(frame.get("previous_response_id").is_none());
    assert_eq!(frame["instructions"], "Unchanged");
    assert_eq!(frame["input"], question());
    finish(&mut socket, &mut client, 1);
    let delta = read(&mut socket);
    assert_eq!(delta["previous_response_id"], "resp_1");
    assert_eq!(delta["input"], follow_up());
    finish(&mut socket, &mut client, 2);
}

fn abort_upgrade(server: &Server) {
    let request = receive(server);
    assert_eq!(request.method(), &Method::Get);
    drop(request.into_writer());
}

#[test]
#[ignore = "exercises all five backoffs, totaling 26 seconds before handshake and response waits"]
fn retry_limit_is_shared_by_stream_disconnects_and_unsent_handshakes() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let server = Server::http("127.0.0.1:0").unwrap();
    let fixture = GuiRuntimeFixture::new(&server);
    configure(&fixture);
    let budget = gui_runtime::RetryBudget::default();
    fixture
        .app
        .state::<crate::codex_gui::GuiState>()
        .proxy
        .retry_budgets
        .bind("fixture-thread", "turn-1", &budget);
    let mut client = connect(&fixture.base_url, GUI_TOKEN).unwrap();
    client
        .get_mut()
        .set_read_timeout(Some(Duration::from_secs(25)))
        .unwrap();
    send(&mut client, host_steer::request("fixture-thread", "turn"));
    let mut socket = accept(&server, "sk-upstream");
    read(&mut socket);
    interrupt_text(&mut socket, &mut client);
    assert_eq!(read(&mut client)["item"]["status"], "incomplete");
    for seconds in [1, 3, 5, 7, 10] {
        let start = Instant::now();
        confirm(&mut client);
        assert!(start.elapsed() + Duration::from_millis(250) >= Duration::from_secs(seconds));
        abort_upgrade(&server);
    }
    let failure = read(&mut client);
    assert_eq!(failure["error"]["code"], "upstream_disconnected");
    assert_eq!(failure["error"]["proxy_reason"], "connection_closed");
    assert!(budget.reserve().is_none(), "no sixth attempt on the host");
    let logs = fs::read_to_string(diagnostic_log_path(fixture.app.handle()).unwrap()).unwrap();
    assert_eq!(logs.matches("responses_recovery_scheduled").count(), 5);
    assert!(server
        .recv_timeout(Duration::from_millis(250))
        .unwrap()
        .is_none());
}

#[test]
fn disabled_or_revoked_connections_cannot_restart_generation() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let server = Server::http("127.0.0.1:0").unwrap();
    let fixture = GuiRuntimeFixture::new(&server);
    let local = configure(&fixture);
    for (address, token) in [(&fixture.base_url, GUI_TOKEN), (&local, "external-key")] {
        let mut client = connect(address, token).unwrap();
        send(&mut client, create(None, follow_up()));
        let mut socket = accept(&server, "sk-upstream");
        read(&mut socket);
        interrupt_text(&mut socket, &mut client);
        assert_eq!(read(&mut client)["item"]["status"], "incomplete");
        let expected = if token == GUI_TOKEN {
            set(&fixture, Scope::AgentHub, false);
            400
        } else {
            let paths = resolve_paths(fixture.app.handle()).unwrap();
            let mut state = read_state(&paths);
            state.local_proxy_lan_api_key = None;
            state.local_proxy_lan_api_keys_changed = true;
            write_state(&paths, &state).unwrap();
            401
        };
        confirm(&mut client);
        assert_eq!(read(&mut client)["status"], expected);
        assert!(server
            .recv_timeout(Duration::from_millis(150))
            .unwrap()
            .is_none());
    }
}

#[test]
fn cancelling_during_reconnect_does_not_send_the_model_input() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let server = Server::http("127.0.0.1:0").unwrap();
    let fixture = GuiRuntimeFixture::new(&server);
    let local = configure(&fixture);
    let mut client = connect(&local, GUI_TOKEN).unwrap();
    send(&mut client, create(None, question()));
    abort_upgrade(&server);
    confirm(&mut client);
    let mut socket = accept(&server, "sk-upstream");
    // Stop after the new handshake but before answering its submission probe.
    client.close(None).unwrap();
    assert!(socket.read().is_err());
    assert!(server
        .recv_timeout(Duration::from_millis(200))
        .unwrap()
        .is_none());
}

#[test]
fn silent_client_without_pong_is_closed_before_or_after_the_recovery_upgrade() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let server = Server::http("127.0.0.1:0").unwrap();
    let fixture = GuiRuntimeFixture::new(&server);
    let local = configure(&fixture);
    for after_upgrade in [false, true] {
        let mut client = connect(&local, GUI_TOKEN).unwrap();
        send(&mut client, create(None, question()));
        abort_upgrade(&server);
        send(&mut client, create(None, follow_up()));
        let upgraded = after_upgrade.then(|| {
            confirm(&mut client);
            accept(&server, "sk-upstream")
        });
        assert!(matches!(client.read().unwrap(), Message::Ping(_)));
        let start = Instant::now();
        // Another WebSocket read or flush would send tungstenite's automatic
        // pong. Leave the TCP connection open and wait for the proxy to close it.
        assert_eof(client.get_mut());
        let elapsed = start.elapsed();
        assert!(elapsed >= Duration::from_millis(4500) && elapsed < Duration::from_secs(8));
        eprintln!("Silent client closed after {elapsed:?} (after upgrade: {after_upgrade})");
        if let Some(mut socket) = upgraded {
            assert_eof(&mut socket.get_mut().tcp);
        }
        assert!(server
            .recv_timeout(Duration::from_millis(200))
            .unwrap()
            .is_none());
    }
}

#[test]
fn text_never_overrides_an_unconfirmed_tool_policy_close_or_invalid_data() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let server = Server::http("127.0.0.1:0").unwrap();
    let fixture = GuiRuntimeFixture::new(&server);
    let local = configure(&fixture);
    for failure in ["tool", "policy", "data"] {
        let mut client = connect(&local, GUI_TOKEN).unwrap();
        send(&mut client, create(None, question()));
        let mut socket = accept(&server, "sk-upstream");
        read(&mut socket);
        let mut events = text_events(1, &["visible"]);
        if failure == "tool" {
            events[4]["item"] =
                json!({"type":"function_call","call_id":"pending","name":"example"});
            events[5]["item"] = events[4]["item"].clone();
        }
        for event in events {
            send(&mut socket, event.clone());
            assert_eq!(read(&mut client), event);
        }
        match failure {
            "policy" => socket
                .close(Some(CloseFrame {
                    code: CloseCode::Policy,
                    reason: "policy".into(),
                }))
                .unwrap(),
            "data" => socket.send(Message::Text("{broken".into())).unwrap(),
            _ => drop(socket),
        }
        let item = read(&mut client);
        assert_eq!(item["item"]["content"][0]["text"], "visible");
        assert_eq!(read(&mut client)["error"]["code"], "upstream_disconnected");
    }
    let logs = fs::read_to_string(diagnostic_log_path(fixture.app.handle()).unwrap()).unwrap();
    assert!(!logs.contains("responses_recovery_scheduled"));
}

#[test]
fn bad_frames_and_timeouts_are_distinct_and_never_trigger_replay() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let server = Server::http("127.0.0.1:0").unwrap();
    let fixture = GuiRuntimeFixture::new(&server);
    configure(&fixture);
    let app = fixture.app.handle();
    let mut settings = read_app_settings(app).unwrap();
    settings.sse_idle_timeout = crate::models::SseIdleTimeoutSettings {
        enabled: true,
        timeout_seconds: 1,
    };
    crate::storage::write_app_settings(app, &settings).unwrap();
    let mut client = connect(&fixture.base_url, GUI_TOKEN).unwrap();
    send(&mut client, create(None, follow_up()));
    let mut socket = accept(&server, "sk-upstream");
    read(&mut socket);
    socket
        .send(Message::Text("not-json-private".into()))
        .unwrap();
    let malformed = read(&mut client);
    assert_eq!(malformed["error"]["code"], "upstream_disconnected");
    assert_eq!(malformed["error"]["proxy_reason"], "invalid_reply");
    send(&mut client, create(None, follow_up()));
    let mut fresh = accept(&server, "sk-upstream");
    read(&mut fresh);
    for event in events(2, true).into_iter().take(2) {
        send(&mut fresh, event.clone());
        assert_eq!(read(&mut client), event);
    }
    let timeout = read(&mut client);
    assert_eq!(timeout["error"]["code"], "upstream_disconnected");
    assert_eq!(timeout["error"]["proxy_reason"], "timeout");
    assert!(server
        .recv_timeout(Duration::from_millis(150))
        .unwrap()
        .is_none());
    let logs = fs::read_to_string(diagnostic_log_path(app).unwrap()).unwrap();
    assert!(logs.contains("ws_invalid_json") && logs.contains("ws_event_idle_timeout"));
    assert!(!logs.contains("not-json-private") && !logs.contains("UnexpectedEof"));
}
