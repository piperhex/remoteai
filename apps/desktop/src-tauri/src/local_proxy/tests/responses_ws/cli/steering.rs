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
        backoff(server, token)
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
            scope.spawn(|| {
                let params = marker(home, "host-steer-pending", TIMEOUT);
                let pending = [0, 1].map(|_| {
                    gui_runtime::PendingSteer::capture(app, "turn/steer", &params)
                        .expect("no matching non-Lite GUI generation")
                });
                fs::write(home.join("host-steer-bound"), []).unwrap();
                let results = marker(home, "host-steer-accepted", Duration::from_secs(1));
                for (index, request) in pending.into_iter().enumerate() {
                    request.accepted(&results[index]);
                }
            });
            active(server, home, token, "host-steer");
        });
    });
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

fn backoff(server: &Server, token: &str) {
    let mut socket = accept(server, token);
    let initial = read(&mut socket);
    assert_full(&initial);
    begin_text(&mut socket, "keep-before-steer");
    drop(socket);
    let mut next = accept(server, token);
    let request = read(&mut next);
    assert_full(&request);
    // Steering during backoff must cancel the automatic continuation itself.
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
