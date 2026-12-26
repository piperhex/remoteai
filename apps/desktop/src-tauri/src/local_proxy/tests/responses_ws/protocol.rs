//! Control events do not consume a turn or authorize blind replay.
use super::*;

#[test]
fn prewarm_is_free_and_expired_connection_rebuilds_the_entire_history() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let server = Server::http("127.0.0.1:0").unwrap();
    let fixture = GuiRuntimeFixture::new(&server);
    configure(&fixture);
    let mut client = connect(&fixture.base_url, GUI_TOKEN).unwrap();
    let developer = json!({"role":"developer","content":"Keep this instruction"});
    let mut warmup = create(None, json!([developer]));
    warmup["generate"] = false.into();
    send(&mut client, warmup);
    let id = read(&mut client)["response"]["id"]
        .as_str()
        .unwrap()
        .to_owned();
    assert_eq!(read(&mut client)["type"], "response.completed");
    assert!(server
        .recv_timeout(Duration::from_millis(100))
        .unwrap()
        .is_none());
    assert!(load_token_usage_summary_entries(fixture.app.handle(), 0)
        .unwrap()
        .is_empty());
    send(&mut client, create(Some(&id), question()));
    let mut socket = accept(&server, "sk-upstream");
    let first = read(&mut socket);
    assert_eq!(first["input"], json!([developer, question()[0]]));
    assert!(first.get("previous_response_id").is_none());
    finish(&mut socket, &mut client, 1);
    send(
        &mut client,
        json!({"type":"response.processed", "response_id":"resp_1"}),
    );
    send(&mut client, create(Some("resp_1"), follow_up()));
    assert_eq!(read(&mut socket)["previous_response_id"], "resp_1");
    send(
        &mut socket,
        json!({"type":"error","status":400,"error":{"code":"websocket_connection_limit_reached"}}),
    );
    let mut next = accept(&server, "sk-upstream");
    let rebuilt = read(&mut next);
    assert!(rebuilt.get("previous_response_id").is_none());
    assert_eq!(rebuilt["input"][1], question()[0]);
    assert_eq!(rebuilt["input"][3], follow_up()[0]);
    finish(&mut next, &mut client, 2);
}

#[test]
fn completion_racing_an_interrupt_and_late_controls_do_not_break_the_next_create() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let server = Server::http("127.0.0.1:0").unwrap();
    let fixture = GuiRuntimeFixture::new(&server);
    let local = configure(&fixture);
    for url in [&fixture.base_url, &local] {
        let mut client = connect(url, GUI_TOKEN).unwrap();
        send(&mut client, create(None, question()));
        let mut upstream = accept(&server, "sk-upstream");
        assert_eq!(read(&mut upstream)["input"], question());
        let mut reply = events(1, true);
        let completed = reply.pop().unwrap();
        for event in reply {
            send(&mut upstream, event.clone());
            assert_eq!(read(&mut client), event);
        }
        let interrupt = json!({
            "type":"response.interrupt", "response_id":"resp_1", "mode":"discard_partial_items"
        });
        send(&mut client, interrupt.clone());
        assert_eq!(read(&mut upstream), interrupt);
        send(&mut upstream, completed.clone());
        assert_eq!(read(&mut client), completed);
        send(&mut client, interrupt);
        send(&mut upstream, steer::accepted("resp_1"));
        let delta = json!([
            {"type":"function_call_output","call_id":"call_1","output":"ok"},
            {"role":"user","content":"first addition"},
            {"role":"user","content":"second addition"}
        ]);
        send(&mut client, create(Some("resp_1"), delta.clone()));
        let next = read(&mut upstream);
        assert_eq!(next["type"], "response.create");
        assert_eq!(next["previous_response_id"], "resp_1");
        assert_eq!(next["input"], delta);
        send(
            &mut upstream,
            json!({"type":"response.interrupt.failed", "response_id":"resp_1"}),
        );
        finish(&mut upstream, &mut client, 2);
        send(&mut client, create(Some("resp_2"), follow_up()));
        assert_eq!(read(&mut upstream)["previous_response_id"], "resp_2");
        finish(&mut upstream, &mut client, 3);
    }
}

#[test]
fn already_streaming_responses_never_retry_or_switch_to_http() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let server = Server::http("127.0.0.1:0").unwrap();
    let fixture = GuiRuntimeFixture::new(&server);
    let local = configure(&fixture);
    for url in [&fixture.base_url, &local] {
        let mut client = connect(url, GUI_TOKEN).unwrap();
        send(&mut client, create(None, question()));
        let mut upstream = accept(&server, "sk-upstream");
        read(&mut upstream);
        for event in events(1, true).into_iter().take(2) {
            send(&mut upstream, event.clone());
            assert_eq!(read(&mut client), event);
        }
        drop(upstream);
        let end = read(&mut client);
        assert_eq!(end["error"]["code"], "upstream_disconnected");
        assert_eq!(end["status"], 400);
        assert_eq!(
            end["error"]["message"] == "client.proxyWebSocket.interrupted",
            url == &fixture.base_url
        );
        assert_eq!(
            end["error"].get("proxy_reason").is_some(),
            url == &fixture.base_url
        );
        assert!(server
            .recv_timeout(Duration::from_millis(150))
            .unwrap()
            .is_none());
    }
}

#[test]
fn malformed_frames_are_rejected_and_a_stopped_listener_cannot_be_reused() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let server = Server::http("127.0.0.1:0").unwrap();
    let fixture = GuiRuntimeFixture::new(&server);
    let local = configure(&fixture);
    let mut client = connect(&local, GUI_TOKEN).unwrap();
    for (frame, code) in [
        (json!({"type":"unknown"}), "unsupported_event"),
        (
            json!({"type":"response.create","input":123}),
            "invalid_input",
        ),
        (
            json!({"type":"response.create","generate":"false"}),
            "invalid_generate",
        ),
        (
            json!({"type":"response.create","previous_response_id":true}),
            "invalid_previous_response_id",
        ),
    ] {
        send(&mut client, frame);
        assert_eq!(read(&mut client)["error"]["code"], code);
    }
    stop_server();
    send(&mut client, create(None, question()));
    assert!(client.read().is_err());
    assert!(server
        .recv_timeout(Duration::from_millis(100))
        .unwrap()
        .is_none());
}

#[test]
fn parallel_tool_results_keep_the_original_output_order_on_a_new_target() {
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
    for index in [1, 0] {
        let event = json!({"type":"response.output_item.done", "output_index":index,
            "item":{"type":"function_call","call_id":format!("call_{index}"),"name":"lookup","arguments":"{}"}});
        send(&mut socket, event.clone());
        assert_eq!(read(&mut client), event);
    }
    let done =
        json!({"type":"response.completed","response":{"id":"resp_parallel","status":"completed"}});
    send(&mut socket, done.clone());
    assert_eq!(read(&mut client), done);
    set(&fixture, Scope::Local, false);
    let items = json!([
        {"type":"function_call_output","call_id":"call_1","output":"second"},
        {"type":"function_call_output","call_id":"call_0","output":"first"}
    ]);
    send(&mut client, create(Some("resp_parallel"), items.clone()));
    let next = http_reply(receive(&server), 2);
    assert_eq!(next["input"][0], question()[0]);
    assert_eq!(next["input"][1]["call_id"], "call_0");
    assert_eq!(next["input"][2]["call_id"], "call_1");
    assert_eq!(next["input"][3], items[0]);
    assert_eq!(next["input"][4], items[1]);
    for event in events(2, false) {
        assert_eq!(read(&mut client), event);
    }
}

#[test]
fn upgrade_preserves_bytes_read_with_http_headers_and_flushes_close_reply() {
    use tungstenite::protocol::frame::Frame;
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let server = Server::http("127.0.0.1:0").unwrap();
    let fixture = GuiRuntimeFixture::new(&server);
    let local = configure(&fixture);
    let url = reqwest::Url::parse(&local).unwrap();
    let address = url.socket_addrs(|| None).unwrap()[0];
    let mut peer = TcpStream::connect(address).unwrap();
    peer.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
    let path = url.path().trim_end_matches('/');
    let mut packet = format!(
        "GET {path}/responses HTTP/1.1\r\nHost: {address}\r\n\
         Connection: Upgrade\r\nUpgrade: websocket\r\n\
         Authorization: Bearer {GUI_TOKEN}\r\nSec-WebSocket-Version: 13\r\n\
         Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n"
    )
    .into_bytes();
    let mut frame = Frame::ping(b"ahead".to_vec());
    frame.header_mut().mask = Some([1, 2, 3, 4]);
    frame.format(&mut packet).unwrap();
    peer.write_all(&packet).unwrap();
    let mut response = BufReader::new(peer);
    let mut line = String::new();
    while response.read_line(&mut line).unwrap() > 0 && !line.ends_with("\r\n\r\n") {}
    assert!(line.starts_with("HTTP/1.1 101"));
    let buffered = response.buffer().to_vec();
    let mut socket =
        WebSocket::from_partially_read(response.into_inner(), buffered, Role::Client, None);
    assert_eq!(
        socket.read().unwrap(),
        Message::Pong(b"ahead".to_vec().into())
    );
    socket.close(None).unwrap();
    assert!(matches!(socket.read(), Ok(Message::Close(_))));
    assert!(server.try_recv().unwrap().is_none());
}
