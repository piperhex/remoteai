//! Exercise turn/steer against the installed CLI and both managed routing paths.
use super::*;

pub(super) fn exercise(home: &Path, upstream: &Server, token: &str) {
    run(home, "steer", upstream, |server| {
        active(server, home, token, "steer")
    });
    run(home, "resumed-steer", upstream, |server| {
        active(server, home, token, "resumed-steer")
    });
    run(home, "recover-steer", upstream, |server| {
        recovering(server, token, None)
    });
    run(home, "silent-steer", upstream, |server| {
        recovering(server, token, Some(home))
    });
}

/// Run the same capture/confirmation pair as the GUI around real non-Lite RPCs.
pub(super) fn host<R: Runtime>(
    home: &Path,
    server: &Server,
    token: &str,
    app: &tauri::AppHandle<R>,
) {
    run(home, "host-steer", server, |server| {
        thread::scope(|scope| {
            scope.spawn(|| confirm_steer(home, "host-steer", app));
            active(server, home, token, "host-steer");
        });
    });
}

fn confirm_steer<R: Runtime>(home: &Path, scenario: &str, app: &tauri::AppHandle<R>) {
    let params = marker(home, &format!("{scenario}-pending"), TIMEOUT);
    let pending = [0, 1].map(|_| {
        gui_runtime::PendingSteer::capture(app, "turn/steer", &params)
            .expect("no matching non-Lite GUI generation")
    });
    fs::write(home.join(format!("{scenario}-bound")), []).unwrap();
    let results = marker(
        home,
        &format!("{scenario}-accepted"),
        Duration::from_secs(1),
    );
    for (index, request) in pending.into_iter().enumerate() {
        request.accepted(&results[index]);
    }
}

#[test]
#[ignore = "requires CODEX_GUI_TEST_CLI (Codex 0.180.0) and Node.js"]
fn installed_cli_continues_steering_after_a_discarded_tool_loses_its_terminal() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let upstream = Server::http("127.0.0.1:0").unwrap();
    let fixture = GuiRuntimeFixture::new(&upstream);
    configure(&fixture);
    let app = fixture.app.handle();
    crate::error_logs::setup(app).unwrap();
    let home = crate::codex_gui::prepare_test_home(app);
    run(&home, "draft-steer", &upstream, |server| {
        let mut first = accept(server, "sk-upstream");
        let initial = read(&mut first);
        assert_full(&initial);
        reconnect::unfinished_call(&mut first, 16);
        fs::write(home.join("draft-steer-draft"), []).unwrap();
        confirm_steer(&home, "draft-steer", app);
        assert_eq!(read(&mut first), steer::interrupt("resp_2"));
        send(&mut first, steer::accepted("resp_2"));
        reconnect::draft_deltas(&mut first, 16);
        send(
            &mut first,
            json!({"type":"response.output_item.interrupted",
            "output_index":1,"item_id":"ct_2"}),
        );
        send(&mut first, json!({"type":"response.metadata"}));
        send(&mut first, json!({"type":"responsesapi.websocket_timing"}));
        assert_eof(&mut first.get_mut().tcp);
        let mut next = accept(server, "sk-upstream");
        let rebuilt = read(&mut next);
        assert_full(&rebuilt);
        assert_eq!(rebuilt["instructions"], initial["instructions"]);
        let items = rebuilt["input"].as_array().unwrap();
        assert_additions(&items[items.len() - 2..]);
        let input = rebuilt["input"].to_string();
        assert_eq!(input.matches("checked-once").count(), 1);
        assert!(!input.contains("draft-only") && !input.contains("call_2"));
        reply(&mut next, 3);
        assert!(delta(&mut next, "resp_3")["input"]
            .to_string()
            .contains("Plain text follow-up"));
        reply(&mut next, 4);
    });
    let errors =
        crate::error_logs::export_errors(crate::error_logs::ErrorLogSource::Proxy).unwrap();
    assert!(errors.entries.is_empty(), "{:?}", errors.entries);
}

fn marker(home: &Path, name: &str, timeout: Duration) -> Value {
    let start = Instant::now();
    let path = home.join(name);
    while !path.exists() {
        assert!(start.elapsed() < timeout, "missing {name}");
        thread::sleep(Duration::from_millis(5));
    }
    serde_json::from_slice(&fs::read(path).unwrap()).unwrap()
}

fn recovering(server: &Server, token: &str, silent: Option<&Path>) {
    let mut socket = accept(server, token);
    let initial = read(&mut socket);
    assert_full(&initial);
    begin_text(&mut socket, "keep-before-steer");
    drop(socket);
    if let Some(home) = silent {
        let mut pending = accept(server, token);
        let continuation = read(&mut pending);
        assert_full(&continuation);
        assert_ne!(continuation["instructions"], initial["instructions"]);
        assert!(continuation["input"]
            .to_string()
            .contains("keep-before-steer"));
        let start = Instant::now();
        fs::write(home.join("silent-steer-bound"), []).unwrap();
        assert_eof(&mut pending.get_mut().tcp);
        let elapsed = start.elapsed();
        assert!(
            elapsed < Duration::from_secs(3),
            "steering took {elapsed:?}"
        );
        eprintln!("Silent resumed socket closed after {elapsed:?}");
    }
    let mut next = accept(server, token);
    let request = read(&mut next);
    assert_full(&request);
    // The next request must contain both additions and no recovery instruction.
    let input = request["input"].as_array().unwrap();
    let count = initial["input"].as_array().unwrap().len();
    assert_eq!(&input[..count], initial["input"].as_array().unwrap());
    assert_eq!(input[count]["role"], "assistant");
    assert_eq!(input[count]["content"][0]["text"], "keep-before-steer");
    assert_additions(&input[count + 1..]);
    assert_eq!(request["instructions"], initial["instructions"]);
    reply(&mut next, 2);
    let follow = delta(&mut next, "resp_2");
    assert!(follow["input"].to_string().contains("Plain text follow-up"));
    reply(&mut next, 3);
}

fn assert_additions(input: &[Value]) {
    assert_eq!(input.len(), 2);
    assert_eq!(input[0]["content"][0]["text"], "First addition");
    assert_eq!(input[1]["content"][0]["text"], "Second addition");
}

fn active(server: &Server, home: &Path, token: &str, scenario: &str) {
    let resumed = scenario == "resumed-steer";
    let mut socket = accept(server, token);
    assert_full(&read(&mut socket));
    if resumed {
        begin_text(&mut socket, "keep-before-steer");
        drop(socket);
        socket = accept(server, token);
        let request = read(&mut socket);
        assert_full(&request);
        assert_eq!(
            request["input"]
                .to_string()
                .matches("keep-before-steer")
                .count(),
            1
        );
    }
    let id = if resumed { "resp_2" } else { "resp_1" };
    stream_steer(&mut socket, id, resumed);
    send(&mut socket, steer::accepted(id));
    marker(
        home,
        &format!("{scenario}-accepted"),
        Duration::from_secs(1),
    );
    let start = Instant::now();
    send(&mut socket, steer::interrupted(id));
    let additions = delta(&mut socket, id);
    let elapsed = start.elapsed();
    assert!(
        elapsed < Duration::from_secs(2),
        "steered create took {elapsed:?}"
    );
    eprintln!("Received steered create after {elapsed:?}");
    verify_steered_turn(&mut socket, additions, resumed);
}

fn verify_steered_turn(socket: &mut Upstream, additions: Value, resumed: bool) {
    let input = additions["input"].as_array().unwrap();
    if resumed {
        assert_additions(input);
    } else {
        assert_eq!(input[0]["type"], "function_call_output");
        assert_eq!(input[0]["call_id"], "call_1");
        assert_eq!(input[0]["output"], "checked-once");
        assert_additions(&input[1..]);
    }
    reply(socket, 3);
    let follow = delta(socket, "resp_3");
    assert!(follow["input"].to_string().contains("Plain text follow-up"));
    assert!(!follow["input"].to_string().contains("call_1"));
    reply(socket, 4);
}

fn stream_steer(socket: &mut Upstream, id: &str, resumed: bool) {
    let index = usize::from(!resumed);
    send(
        socket,
        json!({"type":"response.created","response":{"id":id}}),
    );
    if !resumed {
        // The real CLI must execute this tool once before adding the new messages.
        send(
            socket,
            json!({"type":"response.output_item.done","output_index":0,
            "item":{"type":"function_call","name":"fixture_check","call_id":"call_1","id":"fc_1",
            "arguments":"{}"}}),
        );
    }
    send(
        socket,
        json!({"type":"response.output_item.added","output_index":index,
        "item":{"id":"msg_stream","type":"message","role":"assistant","content":[]}}),
    );
    let delta = json!({"type":"response.output_text.delta","item_id":"msg_stream",
        "output_index":index,"content_index":0,"delta":"resumed-text"});
    steer::stream_until_interrupt(socket, id, &delta);
}
