//! Exercise Codex's own retry loop with a real managed CLI, a mock service
//! and one completed dynamic tool. No partial call may be submitted or run.
use super::*;
use tungstenite::protocol::CloseFrame;

#[test]
#[ignore = "requires CODEX_GUI_TEST_CLI (Codex 0.180.0) and Node.js"]
fn installed_cli_recovers_from_restart_and_expiry_in_the_same_turn() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let upstream = Server::http("127.0.0.1:0").unwrap();
    let fixture = GuiRuntimeFixture::new(&upstream);
    let local = configure(&fixture);
    crate::error_logs::setup(fixture.app.handle()).unwrap();
    let gui = crate::codex_gui::prepare_test_home(fixture.app.handle());
    let external = external_home(&fixture, &local);
    for home in [gui, external] {
        run(&home, "cli-restart", &upstream, |server| {
            restart(server, "sk-upstream")
        });
    }
    let errors =
        crate::error_logs::export_errors(crate::error_logs::ErrorLogSource::Proxy).unwrap();
    assert!(errors.entries.is_empty(), "{:?}", errors.entries);
    let log = fs::read_to_string(diagnostic_log_path(fixture.app.handle()).unwrap()).unwrap();
    assert_eq!(log.matches("responses_cli_retry").count(), 4);
    assert!(!log.contains("responses_recovery_scheduled"));
    assert!(!log.contains("private-close-text"));
}

pub(super) fn restart(server: &Server, token: &str) {
    let mut first = accept(server, token);
    let initial = read(&mut first);
    assert_full(&initial);
    unfinished_call(&mut first, 178);
    first
        .close(Some(CloseFrame {
            code: 1012.into(),
            reason: "private-close-text".into(),
        }))
        .unwrap();

    let mut second = fresh(server, token, &initial);
    for event in disconnect::text_events(3, &[]).into_iter().take(4) {
        send(&mut second, event);
    }
    send(&mut second, expiry());
    let mut last = fresh(server, token, &initial);
    reply(&mut last, 4);
    let follow = delta(&mut last, "resp_4");
    assert!(follow["input"].to_string().contains("Plain text follow-up"));
    reply(&mut last, 5);
}

fn expiry() -> Value {
    json!({"type":"error","status":400,"error":{
        "type":"invalid_request_error","code":"websocket_connection_limit_reached",
        "message":"fixture connection expired"}})
}

#[test]
#[ignore = "requires CODEX_GUI_TEST_CLI (Codex 0.180.0) and Node.js"]
fn installed_cli_owns_one_retry_budget_then_falls_back_to_http() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let upstream = Server::http("127.0.0.1:0").unwrap();
    let fixture = GuiRuntimeFixture::new(&upstream);
    configure(&fixture);
    let gui = crate::codex_gui::prepare_test_home(fixture.app.handle());
    run(&gui, "cli-fallback", &upstream, |server| {
        // One initial attempt plus the CLI's five retries. A first-event
        // rejection must not multiply that budget inside the proxy.
        for _ in 0..=5 {
            let mut socket = accept(server, "sk-upstream");
            assert_full(&read(&mut socket));
            send(&mut socket, expiry());
        }
        assert_full(&http_reply(receive(server), 1));
        let follow = http_reply(receive(server), 2);
        assert_full(&follow);
        assert!(follow["input"].to_string().contains("Plain text follow-up"));
    });
    let log = fs::read_to_string(diagnostic_log_path(fixture.app.handle()).unwrap()).unwrap();
    assert_eq!(log.matches("responses_cli_retry").count(), 6);
}

fn fresh(server: &Server, token: &str, initial: &Value) -> Upstream {
    let mut socket = accept(server, token);
    let request = read(&mut socket);
    assert_full(&request);
    assert_eq!(request["instructions"], initial["instructions"]);
    let input = request["input"].to_string();
    assert_eq!(input.matches("checked-once").count(), 1);
    assert_eq!(input.matches("Look at this image").count(), 1);
    assert!(!input.contains("draft-only"));
    socket
}

pub(super) fn unfinished_call(socket: &mut Upstream, deltas: usize) {
    let mut tool = events(1, true);
    tool[1]["item"]["name"] = "fixture_check".into();
    tool[1]["item"]["arguments"] = "{}".into();
    for event in tool {
        send(socket, event);
    }
    let result = delta(socket, "resp_1");
    assert!(result["input"].to_string().contains("checked-once"));
    for event in disconnect::text_events(2, &[]).into_iter().take(6) {
        send(socket, event);
    }
    send(
        socket,
        json!({"type":"response.output_item.added","output_index":1,
        "item":{"type":"custom_tool_call","id":"ct_2","call_id":"call_2",
            "name":"apply_patch","input":"","status":"in_progress"}}),
    );
    draft_deltas(socket, deltas);
}

pub(super) fn draft_deltas(socket: &mut Upstream, deltas: usize) {
    for _ in 0..deltas {
        send(
            socket,
            json!({"type":"response.custom_tool_call_input.delta",
            "output_index":1,"item_id":"ct_2","delta":"draft-only"}),
        );
    }
}
