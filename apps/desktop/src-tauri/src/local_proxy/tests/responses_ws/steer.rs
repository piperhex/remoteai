//! A steer must reach the current generation even if it never finishes by itself.
use super::*;

mod edge;
mod interrupted_item;

pub(super) fn interrupt(id: &str) -> Value {
    json!({"type":"response.interrupt","response_id":id,"mode":"discard_partial_items"})
}

pub(super) fn accepted(id: &str) -> Value {
    json!({"type":"response.interrupt.accepted","response_id":id})
}

pub(super) fn interrupted(id: &str) -> Value {
    json!({"type":"response.incomplete","response":{"id":id,"status":"incomplete",
        "incomplete_details":{"reason":"interrupted"},"output":[]}})
}

pub(super) fn stream_until_interrupt(socket: &mut Upstream, id: &str, delta: &Value) {
    let start = Instant::now();
    let limit = Duration::from_secs(1);
    socket
        .get_ref()
        .tcp
        .set_read_timeout(Some(Duration::from_millis(10)))
        .unwrap();
    loop {
        assert!(
            start.elapsed() < limit,
            "upstream never received response.interrupt for {id}"
        );
        send(socket, delta.clone());
        match socket.read() {
            Ok(Message::Text(text)) => {
                let latency = start.elapsed();
                assert!(latency < limit);
                assert_eq!(serde_json::from_str::<Value>(&text).unwrap(), interrupt(id));
                socket
                    .get_ref()
                    .tcp
                    .set_read_timeout(Some(TIMEOUT))
                    .unwrap();
                eprintln!("Received interrupt for {id} after {latency:?}");
                return;
            }
            Err(tungstenite::Error::Io(error))
                if matches!(
                    error.kind(),
                    io::ErrorKind::WouldBlock | io::ErrorKind::TimedOut
                ) => {}
            other => panic!("unexpected upstream frame: {other:?}"),
        }
    }
}

fn read_terminal(client: &mut Downstream, id: &str) {
    loop {
        let event = read(client);
        if event["type"] != "response.output_text.delta" {
            assert_eq!(event, accepted(id));
            break;
        }
    }
    assert_eq!(read(client), interrupted(id));
}

#[test]
fn continuous_generation_is_interrupted_before_the_next_create() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let server = Server::http("127.0.0.1:0").unwrap();
    let fixture = GuiRuntimeFixture::new(&server);
    let local = configure(&fixture);
    for url in [&fixture.base_url, &local] {
        let (mut client, mut socket) = open_stream(url, &server);
        let delta = disconnect::text_events(1, &["old"]).pop().unwrap();
        send(&mut client, interrupt("stale"));
        send(&mut client, interrupt("resp_1"));
        send(&mut client, interrupt("resp_1"));
        send(&mut client, create(Some("resp_1"), follow_up()));
        stream_until_interrupt(&mut socket, "resp_1", &delta);
        send(&mut socket, accepted("resp_1"));
        send(&mut socket, interrupted("resp_1"));
        read_terminal(&mut client, "resp_1");
        let next = read(&mut socket);
        assert_eq!(next["type"], "response.create");
        assert_eq!(next["previous_response_id"], "resp_1");
        assert_eq!(next["input"], follow_up());
        finish(&mut socket, &mut client, 2);
    }
    let log = fs::read_to_string(diagnostic_log_path(fixture.app.handle()).unwrap()).unwrap();
    assert!(!log.contains("response_stream_error"));
    let interrupts: Vec<Value> = log
        .lines()
        .map(|line| serde_json::from_str::<Value>(line).unwrap())
        .filter(|value| value["event"] == "responses_interrupt")
        .collect();
    assert_eq!(interrupts.len(), 2);
    for entry in interrupts {
        assert_eq!(entry["outcome"], "upstream");
        let forward = entry["forwardMs"].as_f64().unwrap();
        assert!(forward < 1000.0 && forward <= entry["finishMs"].as_f64().unwrap());
        assert!(!entry.to_string().contains("resp_1"));
        eprintln!("Proxy forwarded interrupt in {forward} ms");
    }
}

fn open_stream(url: &str, server: &Server) -> (Downstream, Upstream) {
    let mut client = connect(url, GUI_TOKEN).unwrap();
    send(&mut client, create(None, question()));
    let mut upstream = accept(server, "sk-upstream");
    assert_eq!(read(&mut upstream)["input"], question());
    for event in disconnect::text_events(1, &["old"]) {
        send(&mut upstream, event.clone());
        assert_eq!(read(&mut client), event);
    }
    (client, upstream)
}

pub(super) fn assert_quiet(socket: &mut Upstream) {
    socket
        .get_ref()
        .tcp
        .set_read_timeout(Some(Duration::from_millis(120)))
        .unwrap();
    assert!(matches!(socket.read(), Err(tungstenite::Error::Io(error))
        if matches!(error.kind(), io::ErrorKind::WouldBlock | io::ErrorKind::TimedOut)));
    socket
        .get_ref()
        .tcp
        .set_read_timeout(Some(TIMEOUT))
        .unwrap();
}

#[test]
fn stale_invalid_and_cross_connection_controls_cannot_target_an_idle_stream() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let server = Server::http("127.0.0.1:0").unwrap();
    let fixture = GuiRuntimeFixture::new(&server);
    let local = configure(&fixture);
    let (mut client, mut upstream) = open_stream(&local, &server);
    let (mut other, mut second) = open_stream(&fixture.base_url, &server);
    send(&mut client, interrupt("old"));
    send(
        &mut client,
        json!({"type":"response.interrupt","response_id":"resp_1","mode":"invalid"}),
    );
    send(
        &mut client,
        json!({"type":"response.interrupt","mode":"discard_partial_items"}),
    );
    client.send(Message::Ping(vec![1, 2].into())).unwrap();
    assert_eq!(client.read().unwrap(), Message::Pong(vec![1, 2].into()));
    assert_quiet(&mut upstream);
    send(&mut client, interrupt("resp_1"));
    upstream
        .get_ref()
        .tcp
        .set_read_timeout(Some(Duration::from_secs(1)))
        .unwrap();
    assert_eq!(read(&mut upstream), interrupt("resp_1"));
    assert_quiet(&mut second);
    other.close(None).unwrap();
    second
        .get_ref()
        .tcp
        .set_read_timeout(Some(Duration::from_secs(1)))
        .unwrap();
    match second.read() {
        Err(tungstenite::Error::Io(e)) => assert!(!matches!(
            e.kind(),
            io::ErrorKind::TimedOut | io::ErrorKind::WouldBlock
        )),
        Ok(Message::Close(_))
        | Err(tungstenite::Error::Protocol(_) | tungstenite::Error::ConnectionClosed) => {}
        result => panic!("expected prompt upstream close, got {result:?}"),
    }
}

#[test]
fn steer_while_reopening_cancels_the_get_and_rebuilds_only_the_new_request() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let server = Server::http("127.0.0.1:0").unwrap();
    let fixture = GuiRuntimeFixture::new(&server);
    let local = configure(&fixture);
    let (mut client, upstream) = open_stream(&local, &server);
    drop(upstream);
    assert_eq!(read(&mut client)["item"]["status"], "incomplete");
    assert!(matches!(client.read().unwrap(), Message::Ping(_)));
    client.flush().unwrap();
    let pending = receive(&server);
    assert_eq!(pending.method(), &Method::Get);
    client
        .get_ref()
        .set_read_timeout(Some(Duration::from_secs(1)))
        .unwrap();
    send(&mut client, interrupt("resp_1"));
    assert_eq!(read(&mut client), accepted("resp_1"));
    let end = read(&mut client);
    assert_eq!(end["type"], "response.incomplete");
    assert_eq!(end["response"]["id"], "resp_1");
    assert_eq!(
        end["response"]["incomplete_details"]["reason"],
        "interrupted"
    );
    drop(pending.into_writer());
    send(&mut client, create(Some("resp_1"), follow_up()));
    let mut fresh = accept(&server, "sk-upstream");
    let frame = read(&mut fresh);
    assert!(frame.get("previous_response_id").is_none());
    assert!(frame.get("instructions").is_none());
    let items = frame["input"].as_array().unwrap();
    assert_eq!(items.len(), 4);
    assert_eq!(items[0], question()[0]);
    assert_eq!(items[2]["content"][0]["text"], "old");
    assert_eq!(items[3], follow_up()[0]);
    finish(&mut fresh, &mut client, 2);
}

#[test]
fn interrupted_context_keeps_final_tools_once_and_omits_partial_items_on_rebuild() {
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
    let reply = events(1, true);
    for event in &reply[..2] {
        send(&mut socket, event.clone());
        assert_eq!(read(&mut client), *event);
    }
    send(&mut client, interrupt("resp_1"));
    assert_eq!(read(&mut socket), interrupt("resp_1"));
    let mut end = interrupted("resp_1");
    end["response"]["output"] =
        json!([{"type":"function_call","call_id":"never-done","status":"incomplete"}]);
    send(&mut socket, end.clone());
    assert_eq!(read(&mut client), end);
    let delta =
        json!([{"type":"function_call_output","call_id":"call_1","output":"ok"}, follow_up()[0]]);
    send(&mut client, create(Some("resp_1"), delta.clone()));
    assert_eq!(read(&mut socket)["input"], delta);
    send(
        &mut socket,
        json!({"type":"error","status":400,"error":{"code":"previous_response_not_found"}}),
    );
    let full = read(&mut socket);
    assert!(full.get("previous_response_id").is_none());
    assert_eq!(
        full["input"],
        json!([question()[0], reply[1]["item"], delta[0], delta[1]])
    );
    finish(&mut socket, &mut client, 2);
}

#[test]
fn uncooperative_upstream_cannot_extend_the_interrupt_deadline_or_restart_old_work() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let server = Server::http("127.0.0.1:0").unwrap();
    let fixture = GuiRuntimeFixture::new(&server);
    let local = configure(&fixture);
    let (mut client, mut socket) = open_stream(&local, &server);
    send(&mut client, interrupt("resp_1"));
    assert_eq!(read(&mut socket), interrupt("resp_1"));
    send(&mut socket, accepted("resp_1"));
    assert_eq!(read(&mut client), accepted("resp_1"));
    let start = Instant::now();
    let writer = thread::spawn(move || {
        let delta = disconnect::text_events(1, &["more"]).pop().unwrap();
        let text = Message::Text(delta.to_string().into());
        while start.elapsed() < Duration::from_secs(4) {
            if socket.send(text.clone()).is_err() {
                return;
            }
            thread::sleep(Duration::from_millis(20));
        }
        panic!("old upstream was never retired");
    });
    client
        .get_ref()
        .set_read_timeout(Some(Duration::from_secs(4)))
        .unwrap();
    let event = read(&mut client);
    assert_eq!(event["type"], "response.incomplete");
    assert_eq!(
        event["response"]["incomplete_details"]["reason"],
        "interrupted"
    );
    assert!(start.elapsed() < Duration::from_secs(3));
    writer.join().unwrap();
    send(&mut client, create(Some("resp_1"), follow_up()));
    let mut fresh = accept(&server, "sk-upstream");
    let rebuilt = read(&mut fresh);
    assert!(rebuilt.get("previous_response_id").is_none());
    assert_eq!(rebuilt["input"].as_array().unwrap().len(), 3);
    assert_eq!(rebuilt["input"][0], question()[0]);
    assert_eq!(rebuilt["input"][1]["type"], "reasoning");
    assert_eq!(rebuilt["input"][2], follow_up()[0]);
    finish(&mut fresh, &mut client, 2);
}

#[test]
fn only_the_requested_interruption_can_anchor_the_next_create() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let server = Server::http("127.0.0.1:0").unwrap();
    let fixture = GuiRuntimeFixture::new(&server);
    let local = configure(&fixture);
    for cause in ["wrong-id", "explicit-error", "unsolicited"] {
        let (mut client, mut upstream) = open_stream(&local, &server);
        let mut event = interrupted("resp_1");
        if cause != "unsolicited" {
            send(&mut client, interrupt("resp_1"));
            assert_eq!(read(&mut upstream), interrupt("resp_1"));
        }
        match cause {
            "wrong-id" => event["response"]["id"] = "resp_other".into(),
            "explicit-error" => event["response"]["error"] = json!({"message":"failed"}),
            _ => {}
        }
        send(&mut upstream, event.clone());
        let end = read(&mut client);
        if cause == "unsolicited" {
            assert_eq!(end, event);
        } else {
            assert_eq!(end["error"]["code"], "upstream_disconnected");
        }
        send(&mut client, create(Some("resp_1"), follow_up()));
        assert_eq!(
            read(&mut client)["error"]["code"],
            "previous_response_not_found"
        );
        if cause == "unsolicited" {
            assert_quiet(&mut upstream);
        } else {
            // A requested interruption ending with an untrusted ID or error
            // must retire the original wire, not merely leave it idle.
            assert_eof(&mut upstream.get_mut().tcp);
        }
    }
    let log = fs::read_to_string(diagnostic_log_path(fixture.app.handle()).unwrap()).unwrap();
    assert_eq!(log.matches("response_stream_error").count(), 3);
}

#[test]
fn losing_the_wire_during_a_tool_never_fabricates_an_interruption_checkpoint() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let server = Server::http("127.0.0.1:0").unwrap();
    let fixture = GuiRuntimeFixture::new(&server);
    let local = configure(&fixture);
    let (mut client, mut upstream) = open_stream(&local, &server);
    let event = json!({"type":"response.function_call_arguments.delta", "delta":"{}"});
    send(&mut upstream, event.clone());
    assert_eq!(read(&mut client), event);
    send(&mut client, interrupt("resp_1"));
    assert_eq!(read(&mut upstream), interrupt("resp_1"));
    drop(upstream);
    assert_eq!(read(&mut client)["error"]["code"], "upstream_disconnected");
    send(&mut client, create(Some("resp_1"), follow_up()));
    assert_eq!(
        read(&mut client)["error"]["code"],
        "previous_response_not_found"
    );
    assert!(server
        .recv_timeout(Duration::from_millis(200))
        .unwrap()
        .is_none());
}
