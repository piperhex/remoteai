//! Races between steering, upstream protocol errors and internal continuations.
use super::*;

#[test]
fn steering_during_a_pong_probe_keeps_the_cli_connection_available() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let server = Server::http("127.0.0.1:0").unwrap();
    let fixture = GuiRuntimeFixture::new(&server);
    let local = configure(&fixture);
    let (mut client, old) = open_stream(&local, &server);
    drop(old);
    assert_eq!(read(&mut client)["item"]["status"], "incomplete");
    assert!(matches!(client.read().unwrap(), Message::Ping(_)));
    client.flush().unwrap();
    let mut pending = accept(&server, "sk-upstream");
    assert!(matches!(client.read().unwrap(), Message::Ping(_)));
    // Send the control before tungstenite can flush the automatic pong.
    let tcp = client.get_ref().try_clone().unwrap();
    let mut writer = WebSocket::from_raw_socket(tcp, Role::Client, None);
    send(&mut writer, interrupt("resp_1"));
    assert_eof(&mut pending.get_mut().tcp);
    assert_eq!(read(&mut client), accepted("resp_1"));
    assert_eq!(
        read(&mut client)["response"]["incomplete_details"]["reason"],
        "interrupted"
    );
    send(&mut client, create(Some("resp_1"), follow_up()));
    let mut fresh = accept(&server, "sk-upstream");
    let request = read(&mut fresh);
    assert!(request.get("previous_response_id").is_none());
    assert_eq!(
        request["input"].as_array().unwrap().last(),
        Some(&follow_up()[0])
    );
    finish(&mut fresh, &mut client, 3);
}

fn awaiting_first_event(url: &str, server: &Server) -> (Downstream, Upstream, Value) {
    let (mut client, old) = open_stream(url, server);
    drop(old);
    assert_eq!(read(&mut client)["item"]["status"], "incomplete");
    let mut next = disconnect::reconnect(server, &mut client);
    let restored = read(&mut next);
    assert!(restored.get("previous_response_id").is_none());
    assert!(restored["input"].to_string().contains("old"));
    (client, next, restored)
}

#[test]
fn a_delayed_recovery_id_is_the_only_target_for_a_pending_interrupt() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let server = Server::http("127.0.0.1:0").unwrap();
    let fixture = GuiRuntimeFixture::new(&server);
    let local = configure(&fixture);
    let (mut client, mut next, _) = awaiting_first_event(&local, &server);
    send(&mut client, interrupt("resp_1"));
    assert_quiet(&mut next);
    send(&mut next, events(2, false)[0].clone());
    next.get_ref()
        .tcp
        .set_read_timeout(Some(Duration::from_secs(1)))
        .unwrap();
    assert_eq!(read(&mut next), interrupt("resp_2"));
    send(&mut next, accepted("resp_2"));
    send(&mut next, interrupted("resp_2"));
    read_terminal(&mut client, "resp_1");
    send(&mut client, create(Some("resp_1"), follow_up()));
    let added = read(&mut next);
    assert_eq!(added["previous_response_id"], "resp_2");
    assert_eq!(added["input"], follow_up());
    assert!(added.get("instructions").is_none());
    finish(&mut next, &mut client, 3);
}

#[test]
fn steering_before_any_recovery_event_discards_the_silent_wire_without_replaying() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let server = Server::http("127.0.0.1:0").unwrap();
    let fixture = GuiRuntimeFixture::new(&server);
    let local = configure(&fixture);
    let (mut client, mut silent, resumed) = awaiting_first_event(&local, &server);
    let start = Instant::now();
    send(&mut client, interrupt("resp_1"));
    send(&mut client, create(Some("resp_1"), follow_up()));
    // No response.created ever arrives, so the old ID must not be sent here.
    assert_eof(&mut silent.get_mut().tcp);
    assert_eq!(read(&mut client), accepted("resp_1"));
    let end = read(&mut client);
    assert_eq!(end["type"], "response.incomplete");
    assert_eq!(end["response"]["id"], "resp_1");
    assert_eq!(
        end["response"]["incomplete_details"]["reason"],
        "interrupted"
    );
    assert!(start.elapsed() < Duration::from_secs(3));
    let mut fresh = accept(&server, "sk-upstream");
    let frame = read(&mut fresh);
    assert!(frame.get("previous_response_id").is_none());
    assert!(frame.get("instructions").is_none());
    let (last, history) = frame["input"].as_array().unwrap().split_last().unwrap();
    assert_eq!(history, resumed["input"].as_array().unwrap());
    assert_eq!(last, &follow_up()[0]);
    finish(&mut fresh, &mut client, 3);
}

#[test]
fn a_lost_recovery_request_before_the_first_event_is_not_a_local_cancellation() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let server = Server::http("127.0.0.1:0").unwrap();
    let fixture = GuiRuntimeFixture::new(&server);
    let local = configure(&fixture);
    let (mut client, mut next, _) = awaiting_first_event(&local, &server);
    send(&mut client, interrupt("resp_1"));
    assert_quiet(&mut next);
    // The upstream disappeared independently, before the proxy's own deadline.
    drop(next);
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

#[test]
fn rejected_interrupt_retires_only_the_old_wire_and_preserves_new_instructions() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let server = Server::http("127.0.0.1:0").unwrap();
    let fixture = GuiRuntimeFixture::new(&server);
    let local = configure(&fixture);
    for failure in [
        json!({"type":"response.interrupt.failed","response_id":"resp_1"}),
        json!({"type":"error","status":400,"error":{"code":"unsupported_event"}}),
    ] {
        let (mut client, mut old) = open_stream(&local, &server);
        send(&mut client, interrupt("resp_1"));
        assert_eq!(read(&mut old), interrupt("resp_1"));
        send(&mut old, failure);
        assert_eq!(read(&mut client), accepted("resp_1"));
        let terminal = read(&mut client);
        assert_eq!(terminal["type"], "response.incomplete");
        assert_eq!(terminal["response"]["id"], "resp_1");
        assert_eq!(
            terminal["response"]["incomplete_details"]["reason"],
            "interrupted"
        );
        send(&mut client, create(Some("resp_1"), follow_up()));
        let mut fresh = accept(&server, "sk-upstream");
        let full = read(&mut fresh);
        assert!(full.get("previous_response_id").is_none());
        assert_eq!(full["input"].as_array().unwrap().len(), 3);
        assert_eq!(full["input"][0], question()[0]);
        assert_eq!(full["input"][1]["type"], "reasoning");
        assert_eq!(full["input"][2], follow_up()[0]);
        finish(&mut fresh, &mut client, 2);
    }
}

#[test]
fn unrelated_provider_errors_and_mismatched_completions_do_not_create_anchors() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let server = Server::http("127.0.0.1:0").unwrap();
    let fixture = GuiRuntimeFixture::new(&server);
    let local = configure(&fixture);
    for (steer, event) in [
        (
            false,
            json!({"type":"error","status":400,"error":{"code":"unsupported_event"}}),
        ),
        (
            true,
            json!({"type":"error","status":400,"error":{"code":"invalid_request"}}),
        ),
        (
            true,
            json!({"type":"error","status":400,"response_id":"other","error":{"code":"unsupported_event"}}),
        ),
        (true, events(2, false).pop().unwrap()),
    ] {
        let (mut client, mut upstream) = open_stream(&local, &server);
        if steer {
            send(&mut client, interrupt("resp_1"));
            assert_eq!(read(&mut upstream), interrupt("resp_1"));
        }
        send(&mut upstream, event.clone());
        if event["type"] == "error" {
            assert_eq!(read(&mut client), event);
        } else {
            assert_eq!(read(&mut client)["error"]["code"], "upstream_disconnected");
        }
        send(&mut client, create(Some("resp_1"), follow_up()));
        assert_eq!(
            read(&mut client)["error"]["code"],
            "previous_response_not_found"
        );
    }
}
