use super::*;

fn fixture() -> (tauri::App<tauri::test::MockRuntime>, tempfile::TempDir) {
    let directory = tempfile::tempdir().unwrap();
    let app = tauri::test::mock_builder()
        .manage(tauri::path::AppDataDirectory(directory.path().to_owned()))
        .build(tauri::test::mock_context(tauri::test::noop_assets()))
        .unwrap();
    (app, directory)
}

fn capture(
    app: &tauri::AppHandle<tauri::test::MockRuntime>,
    url: &str,
    headers: &[(String, String)],
) -> Vec<Header> {
    let paths = resolve_paths(app).unwrap();
    let account = aggregate_official_account(&paths, "ua@example.test");
    let server = Server::http("127.0.0.1:0").unwrap();
    let _upstream = AggregateOfficialUpstream::set(&format!("http://{}", server.server_addr()));
    let worker = thread::spawn(move || {
        let mut request = server
            .recv_timeout(Duration::from_secs(5))
            .unwrap()
            .unwrap();
        let sent = request.headers().to_vec();
        io::copy(request.as_reader(), &mut io::sink()).unwrap();
        request
            .respond(
                Response::from_string(r#"{"id":"response","status":"completed","output":[]}"#)
                    .with_header(Header::from_bytes("Content-Type", "application/json").unwrap()),
            )
            .unwrap();
        sent
    });
    let body = if is_anthropic_messages_endpoint(url) {
        json!({"model":"claude","max_tokens":512,"messages":[{"role":"user","content":"hello"}]})
    } else {
        json!({"input":"hello","stream":false})
    };
    let payload = forward_active_request(ActiveForwardRequest {
        app,
        method: &Method::Post,
        url,
        headers,
        body: body.to_string().into_bytes(),
        target: &ActiveTarget::Official {
            model: "test-model".into(),
        },
        session_id: None,
        account_id_override: aggregate_api::member_account_id(&account),
    })
    .unwrap();
    assert_eq!(payload.status, 200);
    read_upstream_payload(payload);
    worker.join().unwrap()
}

fn values<'a>(headers: &'a [Header], name: &'static str) -> Vec<&'a str> {
    headers
        .iter()
        .filter(|header| header.field.equiv(name))
        .map(|header| header.value.as_str())
        .collect()
}

#[test]
fn responses_use_first_valid_client_headers_and_official_credentials() {
    let (app, _directory) = fixture();
    let agent = "codex_cli_rs/0.170.0 (Windows 11; x86_64) WindowsTerminal";
    let headers = [
        ("User-Agent".into(), "  ".into()),
        ("user-agent".into(), "invalid\r\nX-Injection: bad".into()),
        ("uSeR-aGeNt".into(), agent.into()),
        ("USER-AGENT".into(), "second/1".into()),
        ("Originator".into(), " \t".into()),
        ("originator".into(), "invalid\r\nX-Injection: bad".into()),
        ("oRiGiNaToR".into(), "codex-tui".into()),
        ("ORIGINATOR".into(), "second".into()),
        ("Authorization".into(), "Bearer client-token".into()),
        ("ChatGPT-Account-Id".into(), "client-account".into()),
        ("X-Request-Id".into(), "preserved".into()),
    ];
    let sent = capture(app.handle(), "/v1/responses", &headers);
    assert_eq!(values(&sent, "User-Agent"), [agent]);
    assert!(values(&sent, "X-Injection").is_empty());
    assert_eq!(values(&sent, "originator"), ["codex-tui"]);
    assert_eq!(
        values(&sent, "Authorization"),
        ["Bearer test-token-ua@example.test"]
    );
    assert_eq!(values(&sent, "ChatGPT-Account-Id"), ["test-workspace"]);
    assert_eq!(values(&sent, "X-Request-Id"), ["preserved"]);
}

#[test]
fn originator_falls_back_only_when_no_valid_value_is_present() {
    let (app, _directory) = fixture();
    for (name, value) in [
        ("User-Agent", "codex-tui/0.178.0"),
        ("originator", "  "),
        ("Originator", "bad\r\nX-Injection: bad"),
    ] {
        let headers = [(name.into(), value.into())];
        let sent = capture(app.handle(), "/v1/responses", &headers);
        assert_eq!(values(&sent, "originator"), ["codex_cli_rs"]);
        assert!(values(&sent, "X-Injection").is_empty());
    }
}

#[test]
fn missing_and_blank_agents_follow_the_active_cli_installation() {
    let (app, directory) = fixture();
    let root = directory.path().join("codex-cli");
    for (path, version, headers, originator) in [
        (
            "/responses?client_version=0.1.0",
            "0.171.0",
            vec![],
            "codex_cli_rs",
        ),
        (
            "/v1/responses/compact",
            "0.172.0",
            vec![
                ("user-agent".into(), " ".into()),
                ("Originator".into(), "Codex Desktop".into()),
            ],
            "Codex Desktop",
        ),
    ] {
        let bin = root.join(version).join("bin");
        fs::create_dir_all(&bin).unwrap();
        fs::write(
            bin.join(format!("codex{}", std::env::consts::EXE_SUFFIX)),
            b"fixture",
        )
        .unwrap();
        crate::storage::write_json_atomic(
            &root.join("installed.json"),
            &json!({"version":version}),
        )
        .unwrap();
        let sent = capture(app.handle(), path, &headers);
        assert_eq!(values(&sent, "originator"), [originator]);
        assert_eq!(
            values(&sent, "User-Agent"),
            [format!("codex_cli_rs/{version}")]
        );
    }
}

#[test]
fn incomplete_installation_uses_the_locally_known_client_version() {
    let (app, directory) = fixture();
    let root = directory.path().join("codex-cli");
    crate::storage::write_json_atomic(&root.join("installed.json"), &json!({"version":"0.100.0"}))
        .unwrap();
    crate::storage::write_json_atomic(
        &directory.path().join("official-models-cache.json"),
        &json!({"client_version":"0.175.0"}),
    )
    .unwrap();
    let paths = resolve_paths(app.handle()).unwrap();
    let known = crate::official_models::cached_client_version(&paths);
    let sent = capture(app.handle(), "/v1/responses", &[]);
    assert_eq!(
        values(&sent, "User-Agent"),
        [format!("codex_cli_rs/{known}")]
    );
}

#[test]
fn messages_bridge_keeps_client_identity_without_forwarding_anthropic_headers() {
    let (app, _directory) = fixture();
    let headers = [
        ("User-Agent".into(), "claude-cli/1.2.3".into()),
        ("Originator".into(), "Claude Desktop".into()),
        ("anthropic-version".into(), "2023-06-01".into()),
        ("x-api-key".into(), "client-key".into()),
    ];
    let sent = capture(app.handle(), "/v1/messages", &headers);
    assert_eq!(values(&sent, "User-Agent"), ["claude-cli/1.2.3"]);
    assert_eq!(values(&sent, "originator"), ["Claude Desktop"]);
    assert!(values(&sent, "anthropic-version").is_empty());
    assert!(values(&sent, "x-api-key").is_empty());
}
