const RETRY_USER_AGENT: &str = "codex_cli_rs/0.170.0 (Windows 11; x86_64) codex-tui";

fn authentication_retry_upstream(status: u16) -> (String, thread::JoinHandle<Vec<String>>) {
    let server = Server::http("127.0.0.1:0").unwrap();
    let url = format!("http://{}", server.server_addr());
    let worker = thread::spawn(move || {
        let mut authorizations = Vec::new();
        for status in [status, 200] {
            let mut request = server
                .recv_timeout(Duration::from_secs(10))
                .unwrap()
                .unwrap();
            // A switch to the backup credential must not reuse the failing account's route.
            assert!(!request.headers().iter().any(|h| h.field.equiv("cookie")));
            for (name, expected) in [
                ("User-Agent", RETRY_USER_AGENT),
                ("originator", "codex-tui"),
            ] {
                let values: Vec<_> = request
                    .headers()
                    .iter()
                    .filter(|header| header.field.equiv(name))
                    .map(|header| header.value.as_str())
                    .collect();
                assert_eq!(values, [expected], "{name}");
            }
            authorizations.push(
                request
                    .headers()
                    .iter()
                    .find(|header| header.field.equiv("Authorization"))
                    .unwrap()
                    .value
                    .to_string(),
            );
            let body = String::from_utf8(read_test_upstream_body(&mut request)).unwrap();
            assert!(body.contains("hello"));
            request
                .respond(
                    Response::from_string(r#"{"id":"ok","status":"completed","output":[]}"#)
                        .with_status_code(status)
                        .with_header(Header::from_bytes("Set-Cookie", "__oailb=failed; Path=/").unwrap())
                        .with_header(
                            Header::from_bytes("Content-Type", "application/json").unwrap(),
                        ),
                )
                .unwrap();
        }
        authorizations
    });
    (url, worker)
}

fn authentication_retry_account(paths: &Paths, name: &str, remaining: f64) -> String {
    let member = aggregate_official_account(paths, &format!("{name}@example.test"));
    let id = aggregate_api::member_account_id(&member)
        .unwrap()
        .to_string();
    let mut usage = account_with_usage(&id, remaining, 80.0).usage;
    usage.fetched_at = Some(chrono::Utc::now().to_rfc3339());
    crate::storage::save_usage(&usage_path(paths, &id), &usage).unwrap();
    id
}

#[test]
fn gui_authentication_retry_replays_http_with_backup_credentials() {
    for mode in ["sequential", "concurrent"] {
        for status in [401, 403] {
            assert_gui_authentication_http_retry(mode, status);
        }
    }
}

fn assert_gui_authentication_http_retry(mode: &str, status: u16) {
    let app = breakdown_responsiveness_test_app();
    app.manage(crate::codex_gui::web::WebEventState::default());
    let paths = resolve_paths(app.handle()).unwrap();
    let first = authentication_retry_account(&paths, "expired", 10.0);
    let second = authentication_retry_account(&paths, "healthy", 50.0);
    configure_authentication_retry_gui(&paths, mode, &first);
    let shared = read_state(&paths);
    let (url, worker) = authentication_retry_upstream(status);
    let _upstream = AggregateOfficialUpstream::set(&url);
    let response = handle_proxy_request(
        app.handle(),
        &Method::Post,
        "/codex-gui/v1/responses",
        &[
            ("User-Agent".into(), RETRY_USER_AGENT.into()),
            ("originator".into(), "codex-tui".into()),
        ],
        br#"{"model":"test-model","input":"hello","stream":false}"#.to_vec(),
        Some("auth-http-session"),
        None,
    )
    .unwrap();
    assert_eq!(response.status, 200);
    assert_eq!(
        response.token_usage_account.as_ref().unwrap().account_id,
        second
    );
    assert_eq!(
        worker.join().unwrap(),
        [
            "Bearer test-token-expired@example.test",
            "Bearer test-token-healthy@example.test"
        ]
    );
    let selected = crate::codex_gui::account_selection::read(app.handle()).unwrap();
    assert_eq!(
        selected,
        crate::codex_gui::account_selection::GuiAccountSelection::Account(
            if mode == "concurrent" { first } else { second }
        )
    );
    assert_eq!(
        serde_json::to_value(read_state(&paths)).unwrap(),
        serde_json::to_value(shared).unwrap()
    );
    read_upstream_payload(response);
}

fn configure_authentication_retry_gui(paths: &Paths, mode: &str, first: &str) {
    let root = paths.state_file.parent().unwrap();
    crate::storage::write_json_atomic(
        &root.join("codex-gui-account.json"),
        &json!({"kind":"account", "id":first, "revision":1}),
    )
    .unwrap();
    crate::storage::write_json_atomic(
        &root.join("codex-gui-auto-switch.json"),
        &json!({"enabled":true, "switchOnQuotaExhaustion":false, "mode":mode, "revision":1}),
    )
    .unwrap();
}

#[test]
fn authentication_retry_catches_expired_credentials_before_sending_a_request() {
    use base64::Engine;
    let app = breakdown_responsiveness_test_app();
    let paths = resolve_paths(app.handle()).unwrap();
    let id = authentication_retry_account(&paths, "expired-refresh", 50.0);
    let path = managed_auth_path(&paths, &id);
    let mut auth = read_json(&path).unwrap();
    auth["tokens"]["access_token"] = format!(
        "e30.{}.sig",
        base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(br#"{"exp":0}"#)
    )
    .into();
    crate::storage::write_json_atomic(&path, &auth).unwrap();
    let response = forward_official(OfficialForwardRequest {
        app: app.handle(),
        method: &Method::Post,
        url: "/v1/responses",
        headers: &[],
        body: br#"{"input":"hello"}"#.to_vec(),
        model: "test-model",
        session_id: None,
        account_id_override: Some(&id),
    })
    .unwrap();
    assert_eq!(response.status, 401);
    assert_eq!(
        response.token_usage_account.as_ref().unwrap().account_id,
        id
    );
}

#[test]
fn fingerprint_probe_pins_the_explicit_account_without_session_state() {
    let app = breakdown_responsiveness_test_app();
    let paths = resolve_paths(app.handle()).unwrap();
    let selected = authentication_retry_account(&paths, "fingerprint", 50.0);
    let shared = ManagerStateFile {
        active_account_id: Some("unrelated-account".into()),
        concurrent_account_routing_enabled: true,
        ..Default::default()
    };
    write_state(&paths, &shared).unwrap();
    let upstream = AggregateTestServer::new(
        200,
        "data: {\"type\":\"response.output_text.delta\",\"delta\":\"1, 2\"}\n\n\
data: {\"type\":\"response.completed\"}\n\n",
        vec![("Content-Type", "text/event-stream")],
    );
    let _upstream = AggregateOfficialUpstream::set(&upstream.url);
    let response = probe_official_fingerprint(
        app.handle(),
        &selected,
        "test-model",
        br#"{"model":"test-model","input":[{"role":"user","content":"probe"}],"stream":true,"store":false}"#.to_vec(),
    )
    .unwrap();
    assert_eq!(response.status, 200);
    assert_eq!(response.content_type.as_deref(), Some("text/event-stream"));
    assert!(String::from_utf8(response.body)
        .unwrap()
        .contains("response.output_text.delta"));
    assert_eq!(upstream.calls(), 1);
    let headers = upstream.auth_headers.lock().unwrap();
    assert_eq!(
        headers[0]["authorization"],
        "Bearer test-token-fingerprint@example.test"
    );
    assert_eq!(headers[0]["chatgpt-account-id"], "test-workspace");
    assert_eq!(headers[0]["content-type"], "application/json");
    assert_eq!(headers[0]["accept"], "text/event-stream");
    drop(headers);
    let requests = upstream.requests.lock().unwrap();
    assert_eq!(requests[0].1["model"], "test-model");
    drop(requests);
    assert_eq!(
        read_state(&paths).active_account_id,
        shared.active_account_id
    );
    assert!(read_state(&paths).concurrent_account_routing_enabled);
}
