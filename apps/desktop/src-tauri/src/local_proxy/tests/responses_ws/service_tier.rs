//! Exercise the actual proxy, including the official HTTP encoder and WebSocket reconnects.
use super::*;
use ExternalProxySpeed::{Follow, Force};
use ProxyServiceTier::{Default as Normal, Priority, Ultrafast};

const ACCOUNT: &str = "speed@example.test";
const TOKEN: &str = "test-token-speed@example.test";

fn official(fixture: &GuiRuntimeFixture, server: &Server) -> routing::OfficialListener {
    configure(fixture);
    let paths = resolve_paths(fixture.app.handle()).unwrap();
    let account = gui_image_account(&paths, ACCOUNT);
    let mut state = enabled_concurrent_priority_state();
    crate::storage::change_concurrent_account_routing(&mut state, true, "external speed test");
    state.active_account_id = Some(account);
    write_state(&paths, &state).unwrap();
    routing::mock_official(fixture, server, RequestOrigin::External)
}

fn select(fixture: &GuiRuntimeFixture, speed: ExternalProxySpeed) {
    let app = fixture.app.handle().clone();
    let command = set_local_proxy_service_tier(app, speed);
    let status = tauri::async_runtime::block_on(command).unwrap();
    assert_eq!(status.service_tier, speed);
    assert_eq!(
        status.fast_mode_enabled,
        matches!(speed, Force(Priority | Ultrafast))
    );
}

#[test]
fn external_policy_survives_restart_login_and_stale_renderer_commands() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let server = Server::http("127.0.0.1:0").unwrap();
    let fixture = GuiRuntimeFixture::new(&server);
    let app = fixture.app.handle();
    let paths = resolve_paths(app).unwrap();
    let mut settings = read_app_settings(app).unwrap();
    settings.third_party_app_write = Some(crate::models::ThirdPartyAppWriteSettings {
        write_codex: false,
        ..Default::default()
    });
    write_app_settings(app, &settings).unwrap();
    assert!(!crate::claude_code::should_write_codex_for_app(app).unwrap());
    let account = gui_image_account(&paths, ACCOUNT);
    let mut stale = read_state(&paths);
    stale.local_proxy_listen_on_all_interfaces = false;
    write_state(&paths, &stale).unwrap();
    assert!(start_server_on_port(app.clone(), 0).unwrap());
    assert_eq!(external_speed::current(), Force(Normal));
    for (wire, choice) in [
        ("priority", Force(Priority)),
        ("ultrafast", Force(Ultrafast)),
        ("default", Force(Normal)),
        ("follow", Follow),
    ] {
        assert_eq!(
            serde_json::from_value::<ExternalProxySpeed>(json!(wire)).unwrap(),
            choice
        );
        select(&fixture, choice);
        write_state(&paths, &stale).unwrap();
        stop_server();
        external_speed::select(if choice == Follow {
            Force(Normal)
        } else {
            Follow
        });
        assert!(start_server_on_port(app.clone(), 0).unwrap());
        assert_eq!(
            serde_json::to_value(status(app)).unwrap()["serviceTier"],
            wire
        );
    }
    assert!(serde_json::from_value::<ExternalProxySpeed>(json!("invalid")).is_err());
    assert!(serde_json::from_value::<ProxyServiceTier>(json!("follow")).is_err());
    verify_login_and_renderer(&fixture, account);
    verify_restarted_listener(&server);
}

fn verify_login_and_renderer(fixture: &GuiRuntimeFixture, account: String) {
    let app = fixture.app.handle();
    for login in [Some(account.clone()), Some(account), None] {
        let changed = set_local_proxy_openai_auth_account(app.clone(), login);
        let status = tauri::async_runtime::block_on(changed).unwrap();
        assert_eq!(status.service_tier, Follow);
        assert!(!status.fast_mode_enabled);
        for message in ["default", "priority", "fast", "ultrafast", "follow"] {
            assert!(!set_proxy_service_tier_by_name(message));
        }
        assert_eq!(external_speed::current().override_tier(), None);
    }
}

fn verify_restarted_listener(upstream: &Server) {
    let address = runtime()
        .lock()
        .unwrap()
        .as_ref()
        .unwrap()
        .server
        .server_addr()
        .to_ip()
        .unwrap();
    assert!(address.ip().is_loopback());
    for tier in [Some("priority"), None] {
        let client = post(&format!("http://{address}/v1"), "zstd", tier, false);
        let mut received = receive(upstream);
        assert_eq!(header(&received, "content-encoding"), None);
        let body: Value = serde_json::from_reader(received.as_reader()).unwrap();
        assert_tier(&body, tier);
        runtime_upstream_reply(received, "default");
        assert_eq!(client.join().unwrap(), 200);
    }
}

#[test]
fn following_is_available_without_fast_support_and_leaves_the_gui_independent() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let server = Server::http("127.0.0.1:0").unwrap();
    let fixture = GuiRuntimeFixture::new(&server);
    configure(&fixture);
    let app = fixture.app.handle();
    fixture.speed("fixture-thread", GuiRequestSpeed::Ultrafast);
    let paths = resolve_paths(app).unwrap();
    let mut state = read_state(&paths);
    state.active_provider_id = Some("missing-provider".into());
    write_state(&paths, &state).unwrap();
    assert!(!status(app).fast_mode_available);
    select(&fixture, Follow);
    assert!(update_external_service_tier(app, Force(Priority)).is_err());
    assert_eq!(external_speed::current(), Follow);
    assert_eq!(
        gui_runtime::service_tier(app, Some("fixture-thread")),
        Ultrafast
    );
    let mut gui = connect(&fixture.base_url, GUI_TOKEN).unwrap();
    send(&mut gui, request(None, Some("default")));
    let mut socket = accept(&server, "sk-upstream");
    assert_tier(&read(&mut socket), Some("ultrafast"));
    finish(&mut socket, &mut gui, 1);
    fixture.speed("fixture-thread", GuiRequestSpeed::Normal);
    send(&mut gui, request(Some("resp_1"), Some("priority")));
    assert_tier(&read(&mut socket), Some("default"));
    finish(&mut socket, &mut gui, 2);
    assert_eq!(external_speed::current(), Follow);
    select(&fixture, Force(Normal));
}

#[test]
fn gui_speed_stays_independent_on_two_active_websockets() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let server = Server::http("127.0.0.1:0").unwrap();
    let fixture = GuiRuntimeFixture::new(&server);
    configure(&fixture);
    fixture.speed("first", GuiRequestSpeed::Fast);
    fixture.speed("second", GuiRequestSpeed::Ultrafast);
    let mut first = connect_thread(&fixture.base_url, GUI_TOKEN, "first").unwrap();
    let mut second = connect_thread(&fixture.base_url, GUI_TOKEN, "second").unwrap();
    send(&mut first, request(None, None));
    let mut first_upstream = accept(&server, "sk-upstream");
    assert_tier(&read(&mut first_upstream), Some("priority"));
    send(&mut second, request(None, None));
    let mut second_upstream = accept(&server, "sk-upstream");
    assert_tier(&read(&mut second_upstream), Some("ultrafast"));

    // Neither live response should be interrupted when only the first thread changes its speed.
    fixture.speed("first", GuiRequestSpeed::Normal);
    finish(&mut second_upstream, &mut second, 2);
    finish(&mut first_upstream, &mut first, 1);
    send(&mut first, request(Some("resp_1"), None));
    send(&mut second, request(Some("resp_2"), None));
    assert_tier(&read(&mut first_upstream), Some("default"));
    assert_tier(&read(&mut second_upstream), Some("ultrafast"));
    finish(&mut first_upstream, &mut first, 3);
    finish(&mut second_upstream, &mut second, 4);
}

fn request(previous: Option<&str>, requested: Option<&str>) -> Value {
    let mut body = create(previous, follow_up());
    if let Some(tier) = requested {
        body["service_tier"] = json!(tier);
    }
    body
}

fn assert_tier(body: &Value, expected: Option<&str>) {
    assert_eq!(
        body.get("service_tier"),
        expected.map(|tier| json!(tier)).as_ref()
    );
    assert_eq!(body["model"], MODEL);
}

fn post(
    address: &str,
    encoding: &str,
    requested: Option<&str>,
    lite: bool,
) -> thread::JoinHandle<u16> {
    let mut body = json!({"model": MODEL, "input": follow_up(), "stream": false});
    if let Some(tier) = requested {
        body["service_tier"] = json!(tier);
    }
    let url = format!("{address}/responses");
    let mut client = gui_runtime_client()
        .post(url)
        .bearer_auth(GUI_TOKEN)
        .header("thread-id", "speed-http")
        .header("content-type", "application/json")
        .header("content-encoding", encoding)
        .body(responses_lite::encode(body.to_string().as_bytes(), encoding).unwrap());
    if lite {
        client = client.header("x-openai-internal-codex-responses-lite", "true");
    }
    thread::spawn(move || client.send().unwrap().status().as_u16())
}

fn check_hint(received: &Request, expected: Option<&str>) {
    let hint = match expected {
        None | Some("default") => format!("model={MODEL}"),
        Some(tier) => format!("model={MODEL};tier={tier}"),
    };
    assert_eq!(
        header(received, "x-codex-routing-hint"),
        Some(hint.as_str())
    );
}

fn upstream_socket(server: &Server, expected: Option<&str>) -> Upstream {
    let request = receive(server);
    check_hint(&request, expected);
    accept_request(request, TOKEN)
}

fn upstream_http(server: &Server, expected: Option<&str>) -> (Request, Value) {
    let mut received = receive(server);
    assert_eq!(received.method(), &Method::Post);
    assert_eq!(
        header(&received, "authorization").unwrap(),
        format!("Bearer {TOKEN}")
    );
    assert_eq!(header(&received, "content-encoding"), Some("zstd"));
    check_hint(&received, expected);
    let body: Value = serde_json::from_slice(&read_test_upstream_body(&mut received)).unwrap();
    assert_tier(&body, expected);
    (received, body)
}

fn check_post(server: &Server, expected: Option<&str>, lite: bool) -> Request {
    let (received, body) = upstream_http(server, expected);
    if lite {
        assert_eq!(body["reasoning"]["context"], "all_turns");
    } else {
        assert!(body.pointer("/reasoning/context").is_none());
    }
    assert_eq!(body["input"], follow_up());
    received
}

fn reply_http(received: Request, status: u16) {
    let response = if status == 429 {
        json!({"error":{"message":"rate limited","type":"rate_limit_error"}})
    } else {
        json!({"id":"ok","status":"completed","output":[]})
    };
    received
        .respond(
            Response::from_string(response.to_string())
                .with_status_code(status)
                .with_header(Header::from_bytes("Content-Type", "application/json").unwrap()),
        )
        .unwrap();
}

#[test]
fn official_http_follows_codex_fast_normal_fast_and_freezes_choices_through_retries() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let server = Server::http("127.0.0.1:0").unwrap();
    let fixture = GuiRuntimeFixture::new(&server);
    let listener = official(&fixture, &server);
    for (encoding, lite) in [
        ("zstd", false),
        ("zstd", true),
        ("identity", false),
        ("gzip", true),
    ] {
        select(&fixture, Follow);
        for sent in [
            Some("priority"),
            None,
            Some("priority"),
            Some("default"),
            Some("auto"),
            Some("fast"),
            Some("flex"),
        ] {
            let client = post(&listener.address, encoding, sent, lite);
            reply_http(check_post(&server, sent, lite), 200);
            assert_eq!(client.join().unwrap(), 200);
        }
        for (speed, sent) in [
            (Normal, Some("priority")),
            (Priority, None),
            (Ultrafast, Some("default")),
        ] {
            select(&fixture, Force(speed));
            let client = post(&listener.address, encoding, sent, lite);
            reply_http(check_post(&server, Some(speed.as_str()), lite), 200);
            assert_eq!(client.join().unwrap(), 200);
        }
    }
    for (choice, expected, next) in [
        (Follow, Some("priority"), Force(Normal)),
        (Force(Normal), Some("default"), Follow),
    ] {
        select(&fixture, choice);
        let client = post(&listener.address, "zstd", Some("priority"), false);
        let pending = check_post(&server, expected, false);
        select(&fixture, next);
        reply_http(pending, 429);
        reply_http(check_post(&server, expected, false), 200);
        assert_eq!(client.join().unwrap(), 200);
    }
}

#[test]
fn official_websocket_uses_each_turn_and_keeps_its_tier_across_reconnects() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let server = Server::http("127.0.0.1:0").unwrap();
    let fixture = GuiRuntimeFixture::new(&server);
    let listener = official(&fixture, &server);
    let mut client = connect(&listener.address, GUI_TOKEN).unwrap();
    select(&fixture, Follow);
    send(&mut client, request(None, Some("priority")));
    let mut socket = upstream_socket(&server, Some("priority"));
    assert_tier(&read(&mut socket), Some("priority"));
    verify_active_request(&fixture);
    finish(&mut socket, &mut client, 1);

    send(&mut client, request(Some("resp_1"), None));
    // A different routing hint needs a fresh upstream handshake on the same client socket.
    let mut socket = upstream_socket(&server, None);
    assert_tier(&read(&mut socket), None);
    select(&fixture, Force(Normal));
    send(
        &mut socket,
        json!({
            "type":"error", "status":400, "error":{"code":"websocket_connection_limit_reached"}
        }),
    );
    let mut socket = upstream_socket(&server, None);
    let retry = read(&mut socket);
    assert_tier(&retry, None);
    assert!(retry.get("previous_response_id").is_none());
    finish(&mut socket, &mut client, 2);

    for (index, (choice, sent, expected)) in [
        (Follow, Some("priority"), "priority"),
        (Force(Normal), Some("priority"), "default"),
        (Force(Priority), None, "priority"),
        (Force(Ultrafast), Some("default"), "ultrafast"),
        (Follow, Some("priority"), "priority"),
        (Follow, Some("fast"), "fast"),
        (Follow, Some("flex"), "flex"),
    ]
    .into_iter()
    .enumerate()
    {
        let previous = index + 2;
        select(&fixture, choice);
        send(
            &mut client,
            request(Some(&format!("resp_{previous}")), sent),
        );
        let mut socket = upstream_socket(&server, Some(expected));
        assert_tier(&read(&mut socket), Some(expected));
        finish(&mut socket, &mut client, previous + 1);
    }
}

#[test]
fn websocket_unsent_retry_uses_the_original_policy_until_the_next_create() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let server = Server::http("127.0.0.1:0").unwrap();
    let fixture = GuiRuntimeFixture::new(&server);
    let local = configure(&fixture);
    let mut client = connect(&local, GUI_TOKEN).unwrap();
    select(&fixture, Follow);
    send(&mut client, request(None, Some("priority")));
    let handshake = receive(&server);
    assert_eq!(handshake.method(), &Method::Get);
    select(&fixture, Force(Normal));
    drop(handshake.into_writer());
    let mut next = disconnect::reconnect(&server, &mut client);
    assert_tier(&read(&mut next), Some("priority"));
    finish(&mut next, &mut client, 1);
    send(&mut client, request(Some("resp_1"), Some("priority")));
    assert_tier(&read(&mut next), Some("default"));
    finish(&mut next, &mut client, 2);
}

#[test]
#[ignore = "requires CODEX_GUI_TEST_CLI (Codex 0.180.0) and Node.js"]
fn installed_cli_keeps_single_turn_speed_on_websocket_and_http_fallback() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let server = Server::http("127.0.0.1:0").unwrap();
    let fixture = GuiRuntimeFixture::new(&server);
    let listener = official(&fixture, &server);
    let driver = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../scripts/fixtures/proxy-service-tier-cli.mjs");
    for (websocket, speed) in [
        (true, Follow),
        (false, Follow),
        (false, Force(Normal)),
        (false, Force(Priority)),
        (false, Force(Ultrafast)),
    ] {
        set(&fixture, Scope::Local, websocket);
        select(&fixture, speed);
        thread::scope(|scope| {
            let upstream = scope.spawn(|| cli_upstream(&server, websocket, speed));
            let output = std::process::Command::new("node")
                .arg(&driver)
                .arg(&listener.address)
                .arg(MODEL)
                .output()
                .unwrap();
            assert!(
                output.status.success(),
                "{}",
                String::from_utf8_lossy(&output.stderr)
            );
            upstream.join().unwrap();
        });
    }
}

fn cli_upstream(server: &Server, websocket: bool, speed: ExternalProxySpeed) {
    for (index, sent) in [Some("priority"), None, Some("priority")]
        .into_iter()
        .enumerate()
    {
        let expected = speed.override_tier().map(ProxyServiceTier::as_str).or(sent);
        let reply = events(index + 1, false);
        if websocket {
            let mut socket = upstream_socket(server, expected);
            assert_tier(&read(&mut socket), expected);
            for event in reply {
                send(&mut socket, event);
            }
        } else {
            let (request, _) = upstream_http(server, expected);
            request
                .respond(
                    Response::from_data(service_tier_sse(&reply)).with_header(
                        Header::from_bytes("Content-Type", "text/event-stream").unwrap(),
                    ),
                )
                .unwrap();
        }
        eprintln!(
            "WebSocket={websocket} {speed:?} turn {} upstream tier={expected:?}",
            index + 1
        );
    }
}
