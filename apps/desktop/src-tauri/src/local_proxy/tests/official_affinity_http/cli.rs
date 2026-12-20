//! Exercise real turn metadata through the GUI route without using a live account.
use super::*;

#[test]
#[ignore = "Set CODEX_GUI_TEST_CLI to an installed Codex binary; loopback fixtures only"]
fn installed_cli_replays_only_managed_state_after_tool_calls() {
    let upstream = Server::http("127.0.0.1:0").unwrap();
    let fixture = Fixture::new(&upstream);
    let app = fixture.app.handle();
    app.manage(crate::codex_gui::web::WebEventState::default());
    let paths = resolve_paths(app).unwrap();
    let root = paths.state_file.parent().unwrap();
    crate::storage::write_json_atomic(
        &root.join("codex-gui-account.json"),
        &json!({"kind":"account", "id":fixture.first, "revision":1}),
    )
    .unwrap();
    let proxy = Server::http("127.0.0.1:0").unwrap();
    let base = format!("http://{}/codex-gui/v1", proxy.server_addr());
    let server = thread::spawn(move || serve_turn(upstream));
    let client = thread::spawn(move || run_cli(&base));
    for _ in 0..3 {
        let mut request = proxy
            .recv_timeout(Duration::from_secs(20))
            .unwrap()
            .unwrap();
        assert_eq!(request.url(), "/codex-gui/v1/responses");
        let headers = request
            .headers()
            .iter()
            .map(|h| (h.field.to_string(), h.value.to_string()))
            .collect::<Vec<_>>();
        assert!(header_value(&headers, "x-codex-turn-metadata").is_some());
        assert!(header_value(&headers, "cookie").is_none());
        assert!(header_value(&headers, STATE).is_none());
        let mut body = Vec::new();
        request.as_reader().read_to_end(&mut body).unwrap();
        let session = proxy_session_id(&headers);
        let payload = handle_proxy_request(
            app,
            request.method(),
            request.url(),
            &headers,
            body,
            session.as_deref(),
            None,
        )
        .unwrap();
        respond_payload(request, payload);
    }
    client.join().unwrap();
    server.join().unwrap();
}

fn run_cli(base: &str) {
    let home = tempfile::tempdir().unwrap();
    let config = format!(
        "model = 'gpt-5.4'\nmodel_provider = 'fixture'\ncheck_for_update_on_startup = false\n\
         cli_auth_credentials_store = 'file'\n[analytics]\nenabled = false\n\
         [model_providers.fixture]\nname = 'fixture'\nbase_url = '{base}'\nwire_api = 'responses'\n\
         experimental_bearer_token = 'fixture'\nsupports_websockets = false\n\
         request_max_retries = 0\nstream_max_retries = 0\n"
    );
    fs::write(home.path().join("config.toml"), config).unwrap();
    let mut command = cli_command(home.path());
    let output = tauri::async_runtime::block_on(async {
        tokio::time::timeout(Duration::from_secs(40), command.output())
            .await
            .unwrap()
            .unwrap()
    });
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    assert!(String::from_utf8_lossy(&output.stdout).contains("local-ok"));
}

fn cli_command(home: &Path) -> tokio::process::Command {
    let exe = std::env::var_os("CODEX_GUI_TEST_CLI").unwrap();
    let mut command = tokio::process::Command::new(exe);
    command.env_clear().current_dir(home).kill_on_drop(true);
    for key in ["PATH", "SystemRoot", "PATHEXT", "COMSPEC", "WINDIR"] {
        if let Some(value) = std::env::var_os(key) {
            command.env(key, value);
        }
    }
    for key in [
        "CODEX_HOME",
        "HOME",
        "APPDATA",
        "LOCALAPPDATA",
        "USERPROFILE",
        "TEMP",
        "TMP",
    ] {
        command.env(key, home);
    }
    for name in ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY"] {
        command.env(name, "http://127.0.0.1:1");
    }
    #[cfg(windows)]
    command.creation_flags(0x08000000);
    command.env("NO_PROXY", "127.0.0.1").args([
        "exec",
        "--skip-git-repo-check",
        "--ephemeral",
        "--sandbox",
        "read-only",
        "Local test",
    ]);
    command
}

fn receive_cli_request(upstream: &Server) -> tiny_http::Request {
    let mut request = upstream
        .recv_timeout(Duration::from_secs(15))
        .unwrap()
        .unwrap();
    let body: Value = serde_json::from_slice(&read_test_upstream_body(&mut request)).unwrap();
    let get = |name: &'static str| {
        let mut matches = request.headers().iter().filter(|h| h.field.equiv(name));
        let header = matches.next().unwrap_or_else(|| panic!("missing {name}"));
        assert!(matches.next().is_none(), "duplicate {name}");
        header.value.as_str()
    };
    assert_eq!(get("Content-Encoding"), "zstd");
    assert_eq!(get("Accept-Encoding"), "zstd,gzip");
    let agent = get("User-Agent");
    assert!(agent.contains(&format!("/{} ", get("version"))));
    assert!(!agent.contains(") unknown"));
    let turn: Value = serde_json::from_str(get("x-codex-turn-metadata")).unwrap();
    assert_eq!(get("x-codex-installation-id"), turn["installation_id"]);
    let model = body["model"].as_str().unwrap();
    assert_eq!(get("x-codex-routing-hint"), format!("model={model}"));
    request
}

fn serve_turn(upstream: Server) {
    for step in 1..=3 {
        let request = receive_cli_request(&upstream);
        let cookie = match step {
            1 => None,
            2 => Some("__oailb=route-1; __cf_bm=first; __cflb=stable"),
            _ => Some("__oailb=route-2; __cflb=stable"),
        };
        verify(&request, cookie, (step > 1).then_some("turn-1"));
        let id = format!("resp_{step}");
        let item = if step == 3 {
            json!({"id":"msg_3","type":"message","role":"assistant",
                "content":[{"type":"output_text","text":"local-ok"}]})
        } else {
            let plan = json!({"plan":[{"step":"local check","status":"in_progress"}]});
            json!({"id":format!("fc_{step}"),"call_id":format!("call_{step}"),
                "type":"function_call","name":"update_plan","arguments":plan.to_string()})
        };
        let body: String = [
            json!({"type":"response.created","response":{"id":id}}),
            json!({"type":"response.output_item.done","item":item}),
            json!({"type":"response.completed","response":{"id":id,"status":"completed"}}),
        ]
        .iter()
        .map(|event| format!("data: {event}\n\n"))
        .collect();
        let compressed = zstd::stream::encode_all(body.as_bytes(), 0).unwrap();
        let mut response = Response::from_data(compressed)
            .with_header(Header::from_bytes("Content-Encoding", "zstd").unwrap())
            .with_header(Header::from_bytes("Content-Type", "text/event-stream").unwrap())
            .with_header(
                Header::from_bytes("Set-Cookie", format!("__oailb=route-{step}; Path=/")).unwrap(),
            )
            .with_header(Header::from_bytes(STATE, format!("turn-{step}")).unwrap());
        if step == 1 {
            for cookie in ["__cf_bm=first; Path=/; HttpOnly", "__cflb=stable; Path=/"] {
                response.add_header(Header::from_bytes("Set-Cookie", cookie).unwrap());
            }
        } else if step == 2 {
            response.add_header(
                Header::from_bytes("Set-Cookie", "__cf_bm=; Path=/; Max-Age=0").unwrap(),
            );
        }
        request.respond(response).unwrap();
    }
}
