//! An accepted steer may lose its terminal after the server discards a tool draft.
use super::*;
use crate::error_logs::{export_errors, ErrorLogSource};

fn draft_delta() -> Value {
    json!({"type":"response.custom_tool_call_input.delta",
        "output_index":1,"item_id":"ct_1","delta":"draft-only"})
}

fn interrupted_item() -> Value {
    json!({"type":"response.output_item.interrupted","output_index":1,
        "item":{"type":"custom_tool_call","id":"ct_1","status":"incomplete"}})
}

fn relay(socket: &mut Upstream, client: &mut Downstream, event: Value) {
    send(socket, event.clone());
    assert_eq!(read(client), event);
}

fn start_draft(url: &str, server: &Server, codex: bool) -> (Downstream, Upstream) {
    let mut client = connect(url, GUI_TOKEN).unwrap();
    let mut request = create(None, question());
    if codex {
        request["client_metadata"] = json!({"x-codex-ws-stream-request-start-ms":"1798297356203"});
    }
    send(&mut client, request);
    let mut socket = accept(server, "sk-upstream");
    assert_eq!(read(&mut socket)["input"], question());
    for event in disconnect::text_events(1, &[]).into_iter().take(6) {
        relay(&mut socket, &mut client, event);
    }
    relay(
        &mut socket,
        &mut client,
        json!({"type":"response.output_item.added","output_index":1,
            "item":{"type":"custom_tool_call","id":"ct_1","name":"apply_patch",
                "call_id":"call_1","input":"","status":"in_progress"}}),
    );
    relay(&mut socket, &mut client, draft_delta());
    send(&mut client, interrupt("resp_1"));
    assert_eq!(read(&mut socket), interrupt("resp_1"));
    (client, socket)
}

#[test]
fn accepted_steer_with_discarded_draft_survives_missing_terminal_without_replay() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let server = Server::http("127.0.0.1:0").unwrap();
    let fixture = GuiRuntimeFixture::new(&server);
    let local = configure(&fixture);
    crate::error_logs::setup(fixture.app.handle()).unwrap();
    for url in [&fixture.base_url, &local] {
        let (mut client, mut socket) = start_draft(url, &server, true);
        for event in [
            accepted("resp_1"),
            draft_delta(),
            interrupted_item(),
            json!({"type":"response.metadata"}),
            json!({"type":"responsesapi.websocket_timing"}),
        ] {
            relay(&mut socket, &mut client, event);
        }
        send(&mut client, create(Some("resp_1"), follow_up()));
        let terminal = read(&mut client);
        assert_eq!(terminal["type"], "response.incomplete", "{terminal}");
        assert_eq!(terminal["response"]["id"], "resp_1");
        assert_eq!(
            terminal["response"]["incomplete_details"]["reason"],
            "interrupted"
        );
        assert_eof(&mut socket.get_mut().tcp);
        let mut fresh = accept(&server, "sk-upstream");
        let rebuilt = read(&mut fresh);
        assert!(rebuilt.get("previous_response_id").is_none());
        let reasoning = &disconnect::text_events(1, &[])[5]["item"];
        assert_eq!(
            rebuilt["input"],
            json!([question()[0], reasoning, follow_up()[0]])
        );
        finish(&mut fresh, &mut client, 2);
    }
    assert!(export_errors(ErrorLogSource::Proxy)
        .unwrap()
        .entries
        .is_empty());
    let log = fs::read_to_string(diagnostic_log_path(fixture.app.handle()).unwrap()).unwrap();
    assert_eq!(log.matches("responses_interrupt").count(), 2);
    assert!(!log.contains("responses_cli_retry") && !log.contains("responses_recovery_scheduled"));
}

#[test]
fn an_unconfirmed_or_conflicting_draft_still_requires_review() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let server = Server::http("127.0.0.1:0").unwrap();
    let fixture = GuiRuntimeFixture::new(&server);
    configure(&fixture);
    for case in [
        "other-client",
        "no-ack",
        "bad-ack",
        "conflicting-ack",
        "no-marker",
        "wrong-id",
        "wrong-nested-id",
        "completed",
        "unknown",
    ] {
        let (mut client, mut socket) =
            start_draft(&fixture.base_url, &server, case != "other-client");
        if case == "bad-ack" {
            let mut ack = accepted("resp_1");
            ack["error"] = json!({"code":"unsupported_event"});
            relay(&mut socket, &mut client, ack);
        } else if case != "no-ack" {
            relay(&mut socket, &mut client, accepted("resp_1"));
        }
        if matches!(case, "wrong-id" | "wrong-nested-id") {
            let mut item = interrupted_item();
            if case == "wrong-id" {
                item["response_id"] = "unrelated".into();
            } else {
                item["response"] = json!({"id":"unrelated"});
            }
            send(&mut socket, item);
        } else if case != "no-marker" {
            relay(&mut socket, &mut client, interrupted_item());
        }
        if case == "conflicting-ack" {
            send(
                &mut socket,
                json!({"type":"response.interrupt.failed","response_id":"resp_1"}),
            );
        } else if case == "completed" {
            relay(&mut socket, &mut client, events(1, true)[1].clone());
        } else if case == "unknown" {
            relay(
                &mut socket,
                &mut client,
                json!({"type":"unrecognized.event"}),
            );
        }
        drop(socket);
        assert_eq!(
            read(&mut client)["error"]["code"],
            "upstream_disconnected",
            "{case}"
        );
        send(&mut client, create(Some("resp_1"), follow_up()));
        assert_eq!(
            read(&mut client)["error"]["code"],
            "previous_response_not_found",
            "{case}"
        );
    }
    assert!(server
        .recv_timeout(Duration::from_millis(200))
        .unwrap()
        .is_none());
}
