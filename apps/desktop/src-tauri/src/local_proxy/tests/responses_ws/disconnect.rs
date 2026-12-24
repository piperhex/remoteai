use super::*;
use tungstenite::protocol::{frame::coding::CloseCode, CloseFrame};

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
fn close_mid_text_keeps_only_the_transcript_and_reconnects_on_the_next_user_request() {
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
    send(&mut client, create(Some("resp_1"), follow_up()));
    assert_eq!(read(&mut socket)["previous_response_id"], "resp_1");
    interrupt_text(&mut socket, &mut client);
    let partial = read(&mut client);
    assert_eq!(partial["type"], "response.output_item.done");
    assert_eq!(partial["item"]["status"], "incomplete");
    assert_eq!(partial["item"]["phase"], "final_answer");
    assert_eq!(partial["item"]["content"][0]["text"], "private-fragment");
    assert_eq!(read(&mut client)["error"]["code"], "upstream_disconnected");
    send(&mut client, create(Some("resp_2"), follow_up()));
    assert_eq!(
        read(&mut client)["error"]["code"],
        "previous_response_not_found"
    );
    assert!(server
        .recv_timeout(Duration::from_millis(150))
        .unwrap()
        .is_none());
    send(&mut client, create(Some("resp_1"), follow_up()));
    let mut next = accept(&server, "sk-upstream");
    let rebuilt = read(&mut next);
    assert!(rebuilt.get("previous_response_id").is_none());
    assert_eq!(rebuilt["input"].as_array().unwrap().len(), 3);
    assert_eq!(rebuilt["input"][0], question()[0]);
    finish(&mut next, &mut client, 3);
    let logs = fs::read_to_string(diagnostic_log_path(fixture.app.handle()).unwrap()).unwrap();
    assert!(logs.contains("ws_close_1001"));
    assert!(!logs.contains("private-reason") && !logs.contains("private-fragment"));
}

fn interrupt_text(socket: &mut Upstream, client: &mut Downstream) {
    for event in [
        events(2, false)[0].clone(),
        json!({"type":"response.output_item.added","output_index":1,
            "item":{"id":"msg_2","type":"message","role":"assistant","phase":"final_answer","content":[]}}),
        json!({"type":"response.output_text.delta","output_index":1,"item_id":"msg_2",
            "content_index":0,"delta":"private-fragment"}),
    ] {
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
fn bad_frames_and_timeouts_are_distinct_and_never_trigger_replay() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let server = Server::http("127.0.0.1:0").unwrap();
    let fixture = GuiRuntimeFixture::new(&server);
    let local = configure(&fixture);
    let app = fixture.app.handle();
    let mut settings = read_app_settings(app).unwrap();
    settings.sse_idle_timeout = crate::models::SseIdleTimeoutSettings {
        enabled: true,
        timeout_seconds: 1,
    };
    crate::storage::write_app_settings(app, &settings).unwrap();
    let mut client = connect(&local, GUI_TOKEN).unwrap();
    send(&mut client, create(None, follow_up()));
    let mut socket = accept(&server, "sk-upstream");
    read(&mut socket);
    socket
        .send(Message::Text("not-json-private".into()))
        .unwrap();
    assert_eq!(read(&mut client)["error"]["code"], "upstream_disconnected");
    send(&mut client, create(None, follow_up()));
    let mut fresh = accept(&server, "sk-upstream");
    read(&mut fresh);
    for event in events(2, true).into_iter().take(2) {
        send(&mut fresh, event.clone());
        assert_eq!(read(&mut client), event);
    }
    assert_eq!(read(&mut client)["error"]["code"], "upstream_disconnected");
    assert!(server
        .recv_timeout(Duration::from_millis(150))
        .unwrap()
        .is_none());
    let logs = fs::read_to_string(diagnostic_log_path(app).unwrap()).unwrap();
    assert!(logs.contains("ws_invalid_json") && logs.contains("ws_event_idle_timeout"));
    assert!(!logs.contains("not-json-private") && !logs.contains("UnexpectedEof"));
}
