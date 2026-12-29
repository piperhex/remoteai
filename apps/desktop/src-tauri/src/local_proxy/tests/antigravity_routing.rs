//! Exercise both listeners and the actual saved OAuth profile, isolated from the user's Codex home.
use super::*;
use crate::antigravity_accounts::{self, tests::save_test_login, Request as Action};
use crate::codex_config::LOCAL_PROXY_TOKEN;
use crate::codex_gui::account_selection::{self, GuiAccountSelection};
use tauri::{test::MockRuntime, AppHandle};

fn manage(app: &AppHandle<MockRuntime>, request: Action) -> Result<Value, String> {
    tauri::async_runtime::block_on(antigravity_accounts::antigravity_account_request(
        app.clone(),
        request,
    ))
}

fn reply(server: &Server, expected_model: &str) {
    let mut request = server
        .recv_timeout(Duration::from_secs(15))
        .unwrap()
        .unwrap();
    // The Messages bridge assembles a non-streaming reply from the upstream event stream.
    let stream = expected_model.starts_with("claude-");
    let endpoint = if stream {
        "/v1internal:streamGenerateContent?alt=sse"
    } else {
        "/v1internal:generateContent"
    };
    assert_eq!(request.url(), endpoint);
    let credential = request
        .headers()
        .iter()
        .find(|h| h.field.equiv("Authorization"))
        .unwrap();
    assert_eq!(credential.value.as_str(), "Bearer private-access");
    assert!(!request
        .headers()
        .iter()
        .any(|h| h.field.equiv("x-goog-api-key")));
    let body: Value = serde_json::from_reader(request.as_reader()).unwrap();
    assert_eq!(body["project"], "project");
    assert_eq!(body["model"], expected_model);
    assert!(body
        .pointer("/request/generationConfig/thinkingConfig")
        .is_none());
    let result = json!({"response":{"candidates":[{
        "content":{"role":"model","parts":[{"text":"test reply"}]},"finishReason":"STOP"
    }]}});
    let (content_type, body) = if stream {
        ("text/event-stream", format!("data: {result}\n\n"))
    } else {
        ("application/json", result.to_string())
    };
    request
        .respond(
            tiny_http::Response::from_string(body)
                .with_header(tiny_http::Header::from_bytes("Content-Type", content_type).unwrap()),
        )
        .unwrap();
}

fn generate(base_url: &str, operation: &str, body: Value) {
    let response = gui_runtime_client()
        .post(format!("{base_url}/{operation}"))
        .bearer_auth(LOCAL_PROXY_TOKEN)
        .json(&body)
        .send()
        .unwrap();
    let status = response.status();
    let text = response.text().unwrap();
    assert!(
        status.is_success() && text.contains("test reply"),
        "{status}: {text}"
    );
}

fn check_generation(base_url: &str, gui: bool) {
    generate(
        base_url,
        "responses",
        json!({"model":"gemini-test","input":"hello","stream":false}),
    );
    let messages = json!([{"role":"user","content":"hello"}]);
    generate(
        base_url,
        "messages",
        json!({"model":"claude-test","max_tokens":32,"messages":messages}),
    );
    for level in ["medium", "high"] {
        generate(
            base_url,
            "responses",
            json!({"model":"gemini-3.6-flash","input":"hello",
            "reasoning":{"effort":level},"stream":false}),
        );
    }
    generate(
        base_url,
        "responses",
        json!({"model":"gemini-helium","input":"hello","reasoning":{"effort":"xhigh"}}),
    );
    generate(
        base_url,
        "responses",
        json!({"model":"gemini-helium-low","input":"hello","reasoning":{"effort":"high"}}),
    );
    let mut body = json!({"model":"claude-opus-5-5","max_tokens":32,"messages":messages});
    if gui {
        body["metadata"] = json!({"remoteai_effort":"max"});
    } else {
        body["output_config"] = json!({"effort":"max"});
    }
    generate(base_url, "messages", body);
}

fn assert_catalog(base_url: &str) {
    let response = gui_runtime_client()
        .get(format!("{base_url}/models"))
        .bearer_auth(LOCAL_PROXY_TOKEN)
        .send()
        .unwrap();
    let status = response.status();
    let text = response.text().unwrap();
    assert!(status.is_success(), "{status}: {text}");
    assert!(
        text.contains("gemini-test") && text.contains("claude-test"),
        "{text}"
    );
    assert!(!text.contains("private-"));
    assert!(!text.contains("remoteai_effort_suffix_models"));
    assert!(text.contains("gemini-3.6-flash") && !text.contains("gemini-3.6-flash-medium"));
}

fn assert_cli_models(base_url: &str) {
    let response = gui_runtime_client()
        .get(format!("{base_url}/cli-models"))
        .bearer_auth(LOCAL_PROXY_TOKEN)
        .send()
        .unwrap();
    assert!(response.status().is_success());
    let catalog: Value = serde_json::from_reader(response).unwrap();
    let families = catalog["remoteai_effort_suffix_models"].as_array().unwrap();
    assert_eq!(families.len(), 3);
    for model in ["gemini-3.6-flash", "gemini-helium", "claude-opus-5-5"] {
        assert!(families.contains(&json!(model)));
    }
}

fn assert_client_config(paths: &crate::storage::Paths, base: &str) {
    let config = fs::read_to_string(&paths.current_config).unwrap();
    assert!(crate::codex_config::contains_local_proxy(&config));
    assert!(config.contains(base));
    assert!(!config.contains("private-") && !config.contains("googleapis.com"));
    let settings = config.parse::<toml_edit::DocumentMut>().unwrap();
    let model = settings["model"].as_str().unwrap();
    let catalog = settings["model_catalog_json"].as_str().unwrap();
    let file = paths.codex_home.join(catalog);
    assert_eq!(file.parent(), Some(paths.codex_home.as_path()));
    let contents = fs::read_to_string(file).unwrap();
    let entries: Value = serde_json::from_str(&contents).unwrap();
    let entries = entries["models"].as_array().unwrap();
    assert!(entries.iter().any(|entry| entry["slug"] == model));
    let flash = entries
        .iter()
        .find(|entry| entry["slug"] == "gemini-3.6-flash")
        .unwrap();
    assert_eq!(flash["default_reasoning_level"], "high");
    let levels: Vec<_> = flash["supported_reasoning_levels"]
        .as_array()
        .unwrap()
        .iter()
        .map(|level| level["effort"].as_str().unwrap())
        .collect();
    assert_eq!(levels, ["medium", "high"]);
    assert!(contents.contains("gemini-test") && contents.contains("claude-test"));
    assert!(!contents.contains("private-"));
}

#[test]
fn antigravity_login_supports_independent_gui_and_external_proxy_routes() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let upstream = Server::http("127.0.0.1:0").unwrap();
    antigravity_accounts::tests::TEST_ENDPOINT
        .set(format!("http://{}", upstream.server_addr()))
        .unwrap();
    let fixture = GuiRuntimeFixture::new(&upstream);
    let app = fixture.app.handle();
    let root = app.path().app_data_dir().unwrap();
    let id = save_test_login(&root, "alice");
    let other = save_test_login(&root, "bob");
    let policy = root.join("codex-gui-auto-switch.json");
    let settings = json!({"enabled": true, "mode": "concurrent", "revision": 1});
    crate::storage::write_json_atomic(&policy, &settings).unwrap();
    let original = account_selection::snapshot(app).unwrap();
    account_selection::compare_and_switch(
        app,
        original.revision,
        &GuiAccountSelection::Account("codex-default".into()),
    )
    .unwrap()
    .unwrap();
    let concurrent = || {
        gui_auto_switch::concurrent_usage(
            app,
            &account_selection::snapshot(app).unwrap(),
            Some("test-session"),
        )
        .unwrap()
        .is_some()
    };
    assert!(concurrent());
    let worker = thread::spawn(move || {
        for _ in 0..2 {
            for model in [
                "gemini-test",
                "claude-test",
                "gemini-3.6-flash-medium",
                "gemini-3.6-flash-high",
                "gemini-helium-xhigh",
                "gemini-helium-low",
                "claude-opus-5-5-max",
            ] {
                reply(&upstream, model);
            }
        }
    });
    let catalog = providers::list_providers_blocking(app.clone()).unwrap();
    let entry = catalog.iter().find(|p| p.id == id).unwrap();
    assert!(!entry.active && !entry.has_api_key);
    assert_eq!(entry.name, "Antigravity · alice@example.test");
    assert_eq!(
        entry
            .models
            .iter()
            .filter(|id| id.starts_with("gemini-3.6-flash"))
            .count(),
        1
    );
    assert_eq!(
        json!(entry.model_reasoning_efforts["gemini-3.6-flash"]),
        json!(["medium", "high"])
    );
    assert!(!serde_json::to_string(&catalog)
        .unwrap()
        .contains("private-"));
    let route = GuiAccountSelection::Provider(id.clone());
    account_selection::switch_account(app, route.clone()).unwrap();
    assert!(!concurrent());
    assert_catalog(&fixture.base_url);
    assert_cli_models(&fixture.base_url);
    check_generation(&fixture.base_url, true);
    assert_eq!(
        read_state(&resolve_paths(app).unwrap())
            .active_provider_id
            .as_deref(),
        Some("gui-runtime")
    );
    verify_external(&fixture, &id, &other);
    worker.join().unwrap();
    assert_eq!(account_selection::read(app).unwrap(), route);
    manage(app, Action::Delete { id: other }).unwrap();
    assert_eq!(account_selection::read(app).unwrap(), route);
    manage(app, Action::Delete { id }).unwrap();
    assert_eq!(
        account_selection::read(app).unwrap(),
        GuiAccountSelection::None
    );
    assert!(concurrent());
    assert_eq!(
        serde_json::from_slice::<Value>(&fs::read(&policy).unwrap()).unwrap(),
        settings
    );
    assert!(account_selection::switch_account(app, route).is_err());
}

fn verify_external(fixture: &GuiRuntimeFixture, id: &str, other: &str) {
    let app = fixture.app.handle();
    let activate = || manage(app, Action::Activate { id: id.into() });
    assert_eq!(
        activate().unwrap_err(),
        "client.errorsCodexGui.turnOnProxyModeFirst"
    );
    let base = fixture.external_listener();
    let paths = resolve_paths(app).unwrap();
    assert!(paths
        .codex_home
        .starts_with(app.path().app_data_dir().unwrap()));
    let mut state = read_state(&paths);
    assert_eq!(state.active_provider_id.as_deref(), Some("gui-runtime"));
    state.active_provider_id = None;
    crate::storage::change_concurrent_account_routing(&mut state, true, "Antigravity fixture");
    write_state(&paths, &state).unwrap();
    assert!(read_state(&paths).concurrent_account_routing_enabled);
    assert!(manage(
        app,
        Action::Activate {
            id: "gui-runtime".into()
        }
    )
    .is_err());
    activate().unwrap();
    assert!(!read_state(&paths).concurrent_account_routing_enabled);
    let metadata = manage(app, Action::List).unwrap();
    assert_eq!(metadata[0]["active"], true);
    assert_eq!(metadata[0]["proxyRunning"], true);
    assert_eq!(metadata[1]["active"], false);
    assert!(manage(app, Action::Delete { id: id.into() }).is_err());
    assert!(manage(app, Action::Deactivate { id: other.into() }).is_err());
    assert_eq!(read_state(&paths).active_provider_id.as_deref(), Some(id));
    assert!(!paths.providers.join(format!("{id}.json")).exists());
    assert_client_config(&paths, &base);
    // Restore a missing client config on startup from the saved managed route alone.
    fs::remove_file(&paths.current_config).unwrap();
    providers::ensure_local_proxy_compatible_for_state(&paths).unwrap();
    providers::restore_local_proxy_config_for_state(app).unwrap();
    assert_client_config(&paths, &base);
    assert_catalog(&base);
    check_generation(&base, false);
    providers::switch_provider_blocking(app.clone(), other.into()).unwrap();
    assert_eq!(
        read_state(&paths).active_provider_id.as_deref(),
        Some(other)
    );
    manage(app, Action::Deactivate { id: other.into() }).unwrap();
    assert!(read_state(&paths).active_provider_id.is_none());
}
