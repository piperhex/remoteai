//! Run with CODEX_GUI_TEST_CLI pointing to the official CLI and --ignored.
//! The child sees only isolated homes, a loopback listener and a synthetic image.
use super::*;
use std::{path::Path, process::Command};
use toml_edit::{value, DocumentMut};

#[test]
#[ignore = "requires the official Codex CLI and Node.js"]
fn installed_cli_uses_both_managed_providers_and_recovers_without_replaying() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let upstream = Server::http("127.0.0.1:0").unwrap();
    let fixture = GuiRuntimeFixture::new(&upstream);
    let local = configure(&fixture);
    let gui = crate::codex_gui::prepare_test_home(fixture.app.handle());
    let external = external_home(&fixture, &local);
    for (home, provider) in [
        (gui.as_path(), crate::codex_gui::GUI_PROVIDER_ID),
        (
            external.as_path(),
            crate::codex_config::LOCAL_PROXY_PROVIDER_ID,
        ),
    ] {
        let config = fs::read_to_string(home.join("config.toml"))
            .unwrap()
            .parse::<DocumentMut>()
            .unwrap();
        assert_eq!(config["model_provider"].as_str(), Some(provider));
        assert_eq!(
            config["model_providers"][provider]["supports_websockets"].as_bool(),
            Some(true)
        );
        run(home, "incremental", &upstream, incremental);
        run(home, "steer", &upstream, |server| steer(server, home));
        run(home, "partial-text", &upstream, partial_text);
        run(home, "recover-steer", &upstream, recover_steer);
        run(home, "recover-tool", &upstream, recover_tool);
        run(home, "uncertain-tool", &upstream, uncertain_tool);
        run(home, "recover-failed", &upstream, recover_failed);
        run(home, "cancel", &upstream, cancel);
        run(home, "resume", &upstream, resume);
        run(home, "fallback", &upstream, fallback);
        run(
            home,
            "interrupted-fallback",
            &upstream,
            interrupted_fallback,
        );
        if provider == crate::codex_gui::GUI_PROVIDER_ID {
            let app = fixture.app.handle().clone();
            run(home, "toggle", &upstream, move |server| {
                let toggle = |enabled| {
                    let save = set_proxy_websockets(app.clone(), Scope::AgentHub, enabled);
                    assert_eq!(tauri::async_runtime::block_on(save).unwrap(), enabled);
                };
                toggle_between_turns(server, toggle);
            });
        }
    }
}

#[test]
#[ignore = "requires the official Codex CLI and Node.js"]
fn installed_cli_reuses_the_official_account_route_across_turn_metadata_changes() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let upstream = Server::http("127.0.0.1:0").unwrap();
    let fixture = GuiRuntimeFixture::new(&upstream);
    let app = fixture.app.handle();
    select_official_account(&fixture);
    let official = |server: &Server| {
        let mut socket = accept(server, "test-token-cli@example.test");
        image_tool_and_follow_up(&mut socket);
    };

    // Redirect only the isolated homes to workers with a thread-local mock official URL.
    let gui = crate::codex_gui::prepare_test_home(app);
    let config = gui.join("config.toml");
    let mut doc = fs::read_to_string(&config)
        .unwrap()
        .parse::<DocumentMut>()
        .unwrap();
    let private = routing::mock_official(&fixture, &upstream, RequestOrigin::Gui);
    doc["model_providers"][crate::codex_gui::GUI_PROVIDER_ID]["base_url"] =
        value(private.address.as_str());
    fs::write(config, doc.to_string()).unwrap();
    run(&gui, "official", &upstream, official);
    run(&gui, "recover-tool", &upstream, |server| {
        resume_tool(server, "test-token-cli@example.test")
    });

    let local = routing::mock_official(&fixture, &upstream, RequestOrigin::External);
    let external = external_home(&fixture, &local.address);
    run(&external, "official", &upstream, official);
}

fn select_official_account(fixture: &GuiRuntimeFixture) {
    let app = fixture.app.handle();
    let paths = resolve_paths(app).unwrap();
    let account = gui_image_account(&paths, "cli@example.test");
    let mut state = enabled_concurrent_priority_state();
    crate::storage::change_concurrent_account_routing(&mut state, true, "CLI WebSocket test");
    state.active_account_id = Some(account.clone());
    write_state(&paths, &state).unwrap();
    crate::storage::write_json_atomic(
        &app.path()
            .app_data_dir()
            .unwrap()
            .join("codex-gui-account.json"),
        &json!({"kind":"account", "id":account, "revision":1}),
    )
    .unwrap();
    set(fixture, Scope::AgentHub, true);
    set(fixture, Scope::Local, true);
}

fn external_home(fixture: &GuiRuntimeFixture, address: &str) -> std::path::PathBuf {
    let paths = resolve_paths(fixture.app.handle()).unwrap();
    providers::apply_local_proxy_config_for_paths(&paths).unwrap();
    let mut config = fs::read_to_string(&paths.current_config)
        .unwrap()
        .parse::<DocumentMut>()
        .unwrap();
    let provider = &mut config["model_providers"][crate::codex_config::LOCAL_PROXY_PROVIDER_ID];
    // The test executable writes config.toml. Let the real desktop binary serve
    // its generated --print-local-proxy-token command, as in an installed app.
    assert!(provider.get("experimental_bearer_token").is_none());
    provider["auth"]["command"] = value(env!("CARGO_BIN_EXE_csw"));
    provider["base_url"] = value(address);
    fs::write(&paths.current_config, config.to_string()).unwrap();
    paths.codex_home
}

fn run(home: &Path, scenario: &str, server: &Server, upstream: impl FnOnce(&Server) + Send) {
    eprintln!("Testing {scenario} with {:?}", home.file_name().unwrap());
    let driver = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../scripts/fixtures/proxy-websockets-cli.mjs");
    thread::scope(|scope| {
        let worker = scope.spawn(move || upstream(server));
        let output = Command::new("node")
            .arg(driver)
            .arg(home)
            .arg(scenario)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        worker.join().unwrap();
    });
    assert!(server
        .recv_timeout(Duration::from_millis(250))
        .unwrap()
        .is_none());
}

fn reply(socket: &mut Upstream, n: usize) {
    for event in events(n, n == 1) {
        send(socket, event);
    }
}

fn assert_full(frame: &Value) {
    assert!(frame.get("previous_response_id").is_none());
    let input = frame["input"].to_string();
    assert!(input.contains("input_image") && input.contains("Look at this image"));
    assert!(frame["input"]
        .as_array()
        .unwrap()
        .iter()
        .any(|item| item["role"] == "developer"));
}

fn delta(socket: &mut Upstream, id: &str) -> Value {
    let body = read(socket);
    assert_eq!(body["previous_response_id"], id);
    let input = body["input"].to_string();
    assert!(!input.contains("input_image") && !input.contains("Look at this image"));
    body
}

fn image_tool_and_follow_up(socket: &mut Upstream) {
    let first = read(socket);
    assert_eq!(first["type"], "response.create");
    assert_full(&first);
    reply(socket, 1);
    let tool = delta(socket, "resp_1");
    assert_eq!(tool["input"].as_array().unwrap().len(), 1);
    assert_eq!(tool["input"][0]["type"], "function_call_output");
    assert_eq!(tool["input"][0]["call_id"], "call_1");
    reply(socket, 2);
    let follow = delta(socket, "resp_2");
    assert!(follow["input"].to_string().contains("Plain text follow-up"));
    assert!(!follow["input"].to_string().contains("function_call_output"));
    reply(socket, 3);
}

fn incremental(server: &Server) {
    let mut socket = accept(server, "sk-upstream");
    image_tool_and_follow_up(&mut socket);
    socket.close(None).unwrap();
    drop(socket);
    let mut socket = accept(server, "sk-upstream");
    let restored = read(&mut socket);
    assert_full(&restored);
    assert!(restored["input"]
        .to_string()
        .contains("function_call_output"));
    assert!(restored["input"]
        .to_string()
        .contains("Reconstruct after disconnect"));
    reply(&mut socket, 4);
    delta(&mut socket, "resp_4");
    reply(&mut socket, 5);
    delta(&mut socket, "resp_5");
    // Close after accepting the final request. Neither proxy nor CLI may replay this turn.
}

fn begin_text(socket: &mut Upstream, text: &str) {
    send(socket, events(1, false)[0].clone());
    send(
        socket,
        json!({"type":"response.output_item.added","output_index":0,
            "item":{"id":"msg_1","type":"message","role":"assistant","content":[]}}),
    );
    send(
        socket,
        json!({"type":"response.output_text.delta","item_id":"msg_1",
            "output_index":0,"content_index":0,"delta":text}),
    );
}

fn partial_text(server: &Server) {
    let mut socket = accept(server, "sk-upstream");
    assert_full(&read(&mut socket));
    // Reproduce the observed 35-event stream, including the completed reasoning item.
    let mut fragments = ["字"; 27];
    fragments[0] = "partial-";
    for event in disconnect::text_events(1, &fragments) {
        send(&mut socket, event);
    }
    drop(socket);
    // Resume inside this turn, without synthesizing another user message.
    let mut next = accept(server, "sk-upstream");
    let restored = read(&mut next);
    assert_full(&restored);
    let input = restored["input"].to_string();
    assert!(!input.contains("Plain text follow-up"));
    assert_eq!(input.matches("Look at this image").count(), 1);
    assert_eq!(
        restored["input"].as_array().unwrap().last().unwrap()["role"],
        "assistant"
    );
    assert_eq!(
        input
            .matches(&format!("partial-{}", "字".repeat(26)))
            .count(),
        1
    );
    reply(&mut next, 2);
    let follow = delta(&mut next, "resp_2");
    assert!(follow["input"].to_string().contains("Plain text follow-up"));
    assert!(!follow["input"].to_string().contains("partial-"));
    reply(&mut next, 3);
    delta(&mut next, "resp_3");
    reply(&mut next, 4);
}

fn recover_steer(server: &Server) {
    let mut socket = accept(server, "sk-upstream");
    let initial = read(&mut socket);
    assert_full(&initial);
    begin_text(&mut socket, "keep-before-steer");
    drop(socket);
    let mut next = accept(server, "sk-upstream");
    let request = read(&mut next);
    assert_full(&request);
    let (partial, prefix) = request["input"].as_array().unwrap().split_last().unwrap();
    assert_eq!(prefix, initial["input"].as_array().unwrap());
    assert_eq!(partial["role"], "assistant");
    assert_eq!(partial["content"][0]["text"], "keep-before-steer");
    reply(&mut next, 2);
    let queued = delta(&mut next, "resp_2");
    let items = queued["input"].as_array().unwrap();
    assert_eq!(items.len(), 2);
    assert_eq!(items[0]["content"][0]["text"], "First addition");
    assert_eq!(items[1]["content"][0]["text"], "Second addition");
    reply(&mut next, 3);
    let follow = delta(&mut next, "resp_3");
    assert!(follow["input"].to_string().contains("Plain text follow-up"));
    reply(&mut next, 4);
}

fn recover_tool(server: &Server) {
    resume_tool(server, "sk-upstream");
}

fn uncertain_tool(server: &Server) {
    let mut socket = accept(server, "sk-upstream");
    assert_full(&read(&mut socket));
    for event in events(1, true).into_iter().take(2) {
        send(&mut socket, event);
    }
    // No response.completed or matching result has been received by the proxy.
}

fn resume_tool(server: &Server, token: &str) {
    let mut socket = accept(server, token);
    assert_full(&read(&mut socket));
    reply(&mut socket, 1);
    let tool = delta(&mut socket, "resp_1");
    assert_eq!(tool["input"][0]["type"], "function_call_output");
    send(&mut socket, events(2, false)[0].clone());
    drop(socket);
    let mut next = accept(server, token);
    let restored = read(&mut next);
    assert_full(&restored);
    let input = restored["input"].as_array().unwrap();
    assert_eq!(
        input
            .iter()
            .filter(|item| item["call_id"] == "call_1")
            .count(),
        2
    );
    assert_eq!(input.last().unwrap(), &tool["input"][0]);
    reply(&mut next, 3);
    let follow = delta(&mut next, "resp_3");
    assert!(follow["input"].to_string().contains("Plain text follow-up"));
    reply(&mut next, 4);
}

fn cancel(server: &Server) {
    let mut socket = accept(server, "sk-upstream");
    assert_full(&read(&mut socket));
    begin_text(&mut socket, "stop-here");
    drop(socket);
    assert!(server
        .recv_timeout(Duration::from_millis(1600))
        .unwrap()
        .is_none());
}

fn recover_failed(server: &Server) {
    let mut socket = accept(server, "sk-upstream");
    assert_full(&read(&mut socket));
    begin_text(&mut socket, "kept-after-failure");
    drop(socket);
    let mut next = accept(server, "sk-upstream");
    let resumed = read(&mut next);
    assert!(resumed["input"].to_string().contains("kept-after-failure"));
    send(&mut next, events(2, false)[0].clone());
    send(
        &mut next,
        json!({"type":"response.failed","response":{"id":"resp_2","status":"failed",
            "error":{"type":"server_error","code":"server_error","message":"fixture"}}}),
    );
}

fn steer(server: &Server, home: &Path) {
    let mut socket = accept(server, "sk-upstream");
    assert_full(&read(&mut socket));
    begin_text(&mut socket, "local-ok");
    let ready = home.join("steered");
    let start = Instant::now();
    while !ready.exists() {
        assert!(
            start.elapsed() < TIMEOUT,
            "missing turn/steer acknowledgement"
        );
        thread::sleep(Duration::from_millis(10));
    }
    for event in events(1, false).into_iter().skip(1) {
        send(&mut socket, event);
    }
    let additions = delta(&mut socket, "resp_1");
    let input = additions["input"].as_array().unwrap();
    assert_eq!(input.len(), 2);
    assert_eq!(input[0]["content"][0]["text"], "First addition");
    assert_eq!(input[1]["content"][0]["text"], "Second addition");
    reply(&mut socket, 2);
    let follow = delta(&mut socket, "resp_2");
    assert!(follow["input"].to_string().contains("Plain text follow-up"));
    reply(&mut socket, 3);
}

fn fallback(server: &Server) {
    let request = receive(server);
    assert_eq!(request.method(), &Method::Get);
    request.respond(Response::empty(405)).unwrap();
    assert_full(&http_reply(receive(server), 1));
    let next = http_reply(receive(server), 2);
    assert_full(&next);
    assert!(next["input"].to_string().contains("Plain text follow-up"));
}

fn interrupted_fallback(server: &Server) {
    let request = receive(server);
    assert_eq!(request.method(), &Method::Get);
    request.respond(Response::empty(405)).unwrap();
    assert_full(&http_reply(receive(server), 1));
    let mut post = receive(server);
    assert_eq!(post.method(), &Method::Post);
    let body: Value = serde_json::from_reader(post.as_reader()).unwrap();
    assert_full(&body);
    assert!(body["input"].to_string().contains("Plain text follow-up"));
    // Failure after reading the entire POST, before valid response headers.
    let mut writer = post.into_writer();
    writer.write_all(b"broken status line\r\n\r\n").unwrap();
    writer.flush().unwrap();
}

fn toggle_between_turns(server: &Server, toggle: impl Fn(bool)) {
    let mut socket = accept(server, "sk-upstream");
    assert_full(&read(&mut socket));
    toggle(false);
    reply(&mut socket, 10);
    let post = receive(server);
    toggle(true);
    let body = http_reply(post, 11);
    assert_full(&body);
    assert!(body["input"].to_string().contains("Plain text follow-up"));
    let mut resumed = accept(server, "sk-upstream");
    let rebuilt = read(&mut resumed);
    assert_full(&rebuilt);
    assert!(rebuilt["input"]
        .to_string()
        .contains("Continue incrementally"));
    reply(&mut resumed, 12);
    delta(&mut resumed, "resp_12");
    reply(&mut resumed, 13);
}

fn resume(server: &Server) {
    let mut before = accept(server, "sk-upstream");
    assert_full(&read(&mut before));
    reply(&mut before, 10);
    let mut after = accept(server, "sk-upstream");
    let restored = read(&mut after);
    assert_full(&restored);
    assert!(restored["input"]
        .to_string()
        .contains("Plain text follow-up"));
    reply(&mut after, 11);
    let follow = delta(&mut after, "resp_11");
    assert!(follow["input"]
        .to_string()
        .contains("Continue incrementally"));
    reply(&mut after, 12);
}
