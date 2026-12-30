#[test]
fn fingerprint_official_does_not_change_account_or_copy_session_data() {
    let app = breakdown_responsiveness_test_app();
    let paths = resolve_paths(app.handle()).unwrap();
    let account = authentication_retry_account(&paths, "fingerprint", 50.0);
    let state = ManagerStateFile {
        active_account_id: Some("other".into()),
        concurrent_account_routing_enabled: true,
        ..Default::default()
    };
    write_state(&paths, &state).unwrap();
    let upstream = AggregateTestServer::new(
        200,
        "data: {\"type\":\"response.completed\"}\n\n",
        vec![("Content-Type", "text/event-stream")],
    );
    let _guard = AggregateOfficialUpstream::set(&upstream.url);
    fingerprint::official(app.handle(), &account, "chosen", "numbers").unwrap();
    assert_eq!(upstream.calls(), 1);
    let headers = &upstream.auth_headers.lock().unwrap()[0];
    assert_eq!(
        headers["authorization"],
        "Bearer test-token-fingerprint@example.test"
    );
    assert_eq!(headers["chatgpt-account-id"], "test-workspace");
    assert!(!headers.contains_key("session_id"));
    let request = &upstream.requests.lock().unwrap()[0].1;
    assert_eq!(request["model"], "chosen");
    assert_eq!(request["store"], false);
    assert_eq!(request["input"][0]["content"][0]["text"], "numbers");
    assert!(request["previous_response_id"].is_null());
    assert!(request["tools"].is_null());
    let after = read_state(&paths);
    assert_eq!(after.active_account_id, state.active_account_id);
    assert!(after.concurrent_account_routing_enabled);
}

#[test]
fn fingerprint_official_probes_never_follow_a_redirect_or_retry_an_auth_failure() {
    use crate::model_fingerprint::Failure;
    let app = breakdown_responsiveness_test_app();
    let paths = resolve_paths(app.handle()).unwrap();
    let account = authentication_retry_account(&paths, "one-attempt", 50.0);
    let other = AggregateTestServer::status(200);
    for (status, error) in [(307, Failure::Connection), (401, Failure::Credentials)] {
        let upstream = AggregateTestServer::new(status, "private", vec![("Location", &other.url)]);
        let _guard = AggregateOfficialUpstream::set(&upstream.url);
        assert_eq!(
            fingerprint::official(app.handle(), &account, "chosen", "probe"),
            Err(error)
        );
        assert_eq!(upstream.calls(), 1);
    }
    assert_eq!(other.calls(), 0);
}

#[test]
fn fingerprint_provider_sends_only_to_pinned_endpoint_and_uses_model_format() {
    let upstream = AggregateTestServer::new(200, "{}", vec![]);
    let mut profile = openai_provider(format!("{}/v1", upstream.url));
    profile.kind = ProviderKind::Custom;
    profile
        .model_api_formats
        .insert("chat".into(), ProviderApiFormat::OpenaiChat);
    for model in ["chat", "responses"] {
        let sender = fingerprint::ProviderProbe::new(profile.clone(), model.into()).unwrap();
        sender.send("only the challenge").unwrap();
    }
    let requests = upstream.requests.lock().unwrap();
    assert_eq!(requests.len(), 2);
    assert_eq!(requests[0].0, "/v1/chat/completions");
    assert_eq!(
        requests[0].1["messages"],
        json!([{"role":"user","content":"only the challenge"}])
    );
    assert_eq!(requests[1].0, "/v1/responses");
    assert_eq!(
        requests[1].1["input"][0]["content"][0]["text"],
        "only the challenge"
    );
    assert_eq!(requests[1].1["store"], false);
    assert!(requests
        .iter()
        .all(|(_, body)| !body.to_string().contains("sk-upstream")));
    assert!(upstream
        .auth_headers
        .lock()
        .unwrap()
        .iter()
        .all(|h| h["authorization"] == "Bearer sk-upstream"));
}

#[test]
fn fingerprint_provider_does_not_follow_redirects_or_return_raw_errors() {
    use crate::model_fingerprint::Failure;
    let other = AggregateTestServer::status(200);
    for (code, expected) in [
        (307, Failure::Connection),
        (401, Failure::Credentials),
        (429, Failure::Quota),
    ] {
        let upstream =
            AggregateTestServer::new(code, "private diagnostics", vec![("Location", &other.url)]);
        let mut profile = openai_provider(upstream.url.clone());
        profile.kind = ProviderKind::Custom;
        let sender = fingerprint::ProviderProbe::new(profile, "model".into()).unwrap();
        assert_eq!(sender.send("test"), Err(expected));
        assert_eq!(upstream.calls(), 1);
    }
    assert_eq!(other.calls(), 0);
}

#[test]
fn fingerprint_provider_requires_a_supported_authenticated_endpoint() {
    let mut provider = openai_provider("https://example.test".into());
    assert!(!fingerprint::supported(&provider, "m"));
    provider.kind = ProviderKind::Custom;
    assert!(fingerprint::supported(&provider, "m"));
    provider.api_format = ProviderApiFormat::AnthropicMessages;
    assert!(!fingerprint::supported(&provider, "m"));
    provider.api_format = ProviderApiFormat::OpenaiChat;
    provider.base_url = "http://example.test".into();
    assert!(!fingerprint::supported(&provider, "m"));
    provider.base_url = "https://example.test".into();
    provider.request_options = Some(
        serde_json::from_value(json!({
            "useFullUrl": false, "headers": {"authorization":"custom"}, "body": {}
        }))
        .unwrap(),
    );
    assert!(!fingerprint::supported(&provider, "m"));
    provider.request_options = None;
    provider.api_key.clear();
    assert!(!fingerprint::supported(&provider, "m"));
}

fn fingerprint_app() -> (
    tempfile::TempDir,
    tauri::App<tauri::test::MockRuntime>,
    tauri::WebviewWindow<tauri::test::MockRuntime>,
) {
    let directory = tempfile::tempdir().unwrap();
    let app = tauri::test::mock_builder()
        .manage(tauri::path::AppDataDirectory(directory.path().to_owned()))
        .manage(crate::model_fingerprint::Registry::default())
        .invoke_handler(tauri::generate_handler![
            crate::model_fingerprint::model_fingerprint_request
        ])
        .build(tauri::test::mock_context(tauri::test::noop_assets()))
        .unwrap();
    let main = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .unwrap();
    (directory, app, main)
}

fn fingerprint_ipc(request: Value) -> tauri::webview::InvokeRequest {
    let origin = if cfg!(windows) {
        "http://tauri.localhost"
    } else {
        "tauri://localhost"
    };
    tauri::webview::InvokeRequest {
        cmd: "model_fingerprint_request".into(),
        callback: tauri::ipc::CallbackFn(0),
        error: tauri::ipc::CallbackFn(1),
        url: origin.parse().unwrap(),
        body: json!({ "request": request }).into(),
        headers: Default::default(),
        invoke_key: tauri::test::INVOKE_KEY.into(),
    }
}

#[test]
fn fingerprint_rejects_child_webviews_before_listing_sources_or_spending_quota() {
    let (_directory, _app, main) = fingerprint_app();
    let child = main
        .as_ref()
        .window()
        .add_child(
            tauri::webview::WebviewBuilder::new("browser-tab", Default::default()),
            tauri::LogicalPosition::new(0., 0.),
            tauri::LogicalSize::new(100., 100.),
        )
        .unwrap();
    let child = Box::new(child);
    for request in [
        json!({"action":"list"}),
        json!({"action":"start","runId":uuid::Uuid::new_v4(),
            "target":{"kind":"provider","id":"saved","model":"example"}}),
    ] {
        let error = tauri::test::get_ipc_response(&child, fingerprint_ipc(request)).unwrap_err();
        assert_eq!(error, json!("unavailable"));
    }
}

#[test]
fn fingerprint_official_login_is_enough_without_a_provider_or_model_cache() {
    let (_directory, app, main) = fingerprint_app();
    let paths = resolve_paths(app.handle()).unwrap();
    let id = authentication_retry_account(&paths, "official-only", 50.0);
    let request = fingerprint_ipc(json!({"action":"list"}));
    let list = tauri::test::get_ipc_response(&main, request)
        .unwrap()
        .deserialize::<Value>()
        .unwrap();
    assert_eq!(list.as_array().unwrap().len(), 1);
    assert_eq!(list[0]["kind"], "official");
    assert_eq!(list[0]["id"], id);
    assert_eq!(list[0]["model"], crate::providers::DEFAULT_OFFICIAL_MODEL);
    assert_eq!(
        list[0]["models"],
        json!([crate::providers::DEFAULT_OFFICIAL_MODEL])
    );
}

#[test]
fn fingerprint_command_lists_safe_metadata_and_scores_a_saved_provider_offline() {
    let (_directory, app, main) = fingerprint_app();
    let paths = resolve_paths(app.handle()).unwrap();
    let account = authentication_retry_account(&paths, "ordinary", 50.0);
    let replies: Vec<remoteai_dubias::Output> = serde_json::from_str(include_str!(
        "../../../../../../packages/dubias/tests/haiku.json"
    ))
    .unwrap();
    let body = json!({"output_text":replies[0].text}).to_string();
    let upstream = AggregateTestServer::new(200, &body, vec![]);
    let mut profile = openai_provider(upstream.url.clone());
    profile.kind = ProviderKind::Custom;
    profile.id = "saved".into();
    profile.name = "Example".into();
    profile.model_selection_controlled_by_codex = false;
    crate::storage::write_json_atomic(
        &paths.providers.join("saved.json"),
        &serde_json::to_value(&profile).unwrap(),
    )
    .unwrap();
    let send = |value| {
        tauri::test::get_ipc_response(&main, fingerprint_ipc(value))
            .unwrap()
            .deserialize::<Value>()
            .unwrap()
    };
    let list = send(json!({"action":"list"}));
    let items = list.as_array().unwrap();
    assert!(items
        .iter()
        .any(|item| item["kind"] == "official" && item["id"] == account));
    assert!(items
        .iter()
        .any(|item| item["kind"] == "provider" && item["id"] == "saved"));
    for private in [
        "sk-upstream",
        "apiKey",
        "baseUrl",
        "access_token",
        &upstream.url,
    ] {
        assert!(!list.to_string().contains(private));
    }
    assert_eq!(upstream.calls(), 0);
    let id = uuid::Uuid::new_v4();
    let start = json!({"action":"start","runId":id,
        "target":{"kind":"provider","id":"saved","model":profile.model}});
    assert_eq!(send(start.clone())["phase"], "running");
    let deadline = std::time::Instant::now() + Duration::from_secs(30);
    let status = loop {
        let status = send(json!({"action":"status","runId":id}));
        if status["phase"] != "running" {
            break status;
        }
        assert!(std::time::Instant::now() < deadline);
        thread::sleep(Duration::from_millis(30));
    };
    assert_eq!(status["phase"], "complete", "{status}");
    assert_eq!(status["analysis"]["usedSamples"], 3);
    assert_eq!(send(start), status);
    assert_eq!(upstream.calls(), 3);
    assert!(!status.to_string().contains("sk-upstream"));
    assert!(!status.to_string().contains("output_text"));
}
