use super::gui_speed::GuiRequestSpeed;

// The external speed is process-wide; tests that mutate it must not race one another.
static GUI_SPEED_TEST_LOCK: Mutex<()> = Mutex::new(());

#[test]
fn help_requests_use_only_gui_selection_and_do_not_inherit_custom_prompts() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    use crate::codex_config::{HELP_ACCOUNT_REVISION_HEADER, HELP_REQUEST_PURPOSE, LOCAL_PROXY_REQUEST_PURPOSE_HEADER};
    use crate::codex_gui::account_selection;
    let _guard = GUI_SPEED_TEST_LOCK.lock().unwrap();
    let upstream = Server::http("127.0.0.1:0").unwrap();
    let fixture = GuiRuntimeFixture::new(&upstream);
    let selection = account_selection::snapshot(fixture.app.handle()).unwrap();
    let paths = resolve_paths(fixture.app.handle()).unwrap();
    write_state(&paths, &ManagerStateFile::default()).unwrap();
    let prompt_path = fixture.app.path().app_data_dir().unwrap().join("codex-gui-system-prompts.json");
    crate::storage::write_json_atomic(&prompt_path, &json!({
        "filterEnabled": true, "filterRules": ["Original help instructions"],
        "injectionEnabled": true, "injectionPrompts": ["private custom prompt"]
    })).unwrap();
    let worker = thread::spawn(move || {
        let mut request = upstream.recv_timeout(Duration::from_secs(5)).unwrap().unwrap();
        let body: Value = serde_json::from_reader(request.as_reader()).unwrap();
        assert_eq!(body["instructions"], "Original help instructions");
        assert!(!body.to_string().contains("private custom prompt"));
        assert!(!request.headers().iter().any(|header| header.field.as_str().as_str()
            .eq_ignore_ascii_case(HELP_ACCOUNT_REVISION_HEADER)));
        runtime_upstream_reply(request, "default");
    });
    let response = gui_runtime_client().post(format!("{}/responses", fixture.base_url))
        .bearer_auth(crate::codex_config::LOCAL_PROXY_TOKEN)
        .header(LOCAL_PROXY_REQUEST_PURPOSE_HEADER, HELP_REQUEST_PURPOSE)
        .header(HELP_ACCOUNT_REVISION_HEADER, selection.revision.to_string())
        .json(&json!({"model": "gpt-5.6-sol", "input": "help", "stream": false,
            "instructions": "Original help instructions"})).send().unwrap();
    assert!(response.status().is_success(), "{}", response.status());
    worker.join().unwrap();
    assert_eq!(account_selection::snapshot(fixture.app.handle()).unwrap().revision, selection.revision);
}

#[test]
fn help_requests_reject_a_stale_selection_without_contacting_the_provider() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    use crate::codex_config::{HELP_ACCOUNT_REVISION_HEADER, HELP_REQUEST_PURPOSE, LOCAL_PROXY_REQUEST_PURPOSE_HEADER};
    let _guard = GUI_SPEED_TEST_LOCK.lock().unwrap();
    let upstream = Server::http("127.0.0.1:0").unwrap();
    let fixture = GuiRuntimeFixture::new(&upstream);
    let selection = crate::codex_gui::account_selection::snapshot(fixture.app.handle()).unwrap();
    let response = gui_runtime_client().post(format!("{}/responses", fixture.base_url))
        .bearer_auth(crate::codex_config::LOCAL_PROXY_TOKEN)
        .header(LOCAL_PROXY_REQUEST_PURPOSE_HEADER, HELP_REQUEST_PURPOSE)
        .header(HELP_ACCOUNT_REVISION_HEADER, (selection.revision + 1).to_string())
        .json(&json!({"model": "gpt-5.6-sol", "input": "help", "stream": false})).send().unwrap();
    assert!(!response.status().is_success());
    assert!(upstream.recv_timeout(Duration::from_millis(50)).unwrap().is_none());
}

struct GuiRuntimeFixture {
    app: tauri::App<tauri::test::MockRuntime>,
    base_url: String,
}

#[test]
fn help_model_is_not_replaced_by_provider_defaults_or_image_routing() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    use crate::codex_config::{HELP_ACCOUNT_REVISION_HEADER, HELP_REQUEST_PURPOSE, LOCAL_PROXY_REQUEST_PURPOSE_HEADER};
    let _guard = GUI_SPEED_TEST_LOCK.lock().unwrap();
    let upstream = Server::http("127.0.0.1:0").unwrap();
    let fixture = GuiRuntimeFixture::new(&upstream);
    let paths = resolve_paths(fixture.app.handle()).unwrap();
    let mut provider = providers::read_provider(&paths, "gui-runtime").unwrap();
    provider.model = "provider-default".into();
    provider.models = vec!["provider-default".into(), "admin-official".into()];
    provider.model_selection_controlled_by_codex = false;
    crate::storage::write_json_atomic(&paths.providers.join("gui-runtime.json"), &serde_json::to_value(&provider).unwrap()).unwrap();
    let snapshot = crate::codex_gui::account_selection::snapshot(fixture.app.handle()).unwrap();
    let worker = thread::spawn(move || {
        let mut request = upstream.recv_timeout(Duration::from_secs(5)).unwrap().unwrap();
        let body: Value = serde_json::from_reader(request.as_reader()).unwrap();
        assert_eq!(body["model"], "admin-official");
        assert_eq!(body["input"][0]["content"][0]["type"], "input_image");
        runtime_upstream_reply(request, "default");
        assert!(upstream.recv_timeout(Duration::from_millis(500)).unwrap().is_none());
    });
    let send = |model: &str| gui_runtime_client().post(format!("{}/responses", fixture.base_url))
        .bearer_auth(crate::codex_config::LOCAL_PROXY_TOKEN)
        .header(LOCAL_PROXY_REQUEST_PURPOSE_HEADER, HELP_REQUEST_PURPOSE)
        .header(HELP_ACCOUNT_REVISION_HEADER, snapshot.revision.to_string())
        .json(&json!({"model": model, "input": [{"role": "user", "content": [
            {"type": "input_image", "image_url": "data:image/png;base64,AQID"}]}], "stream": false})).send().unwrap();
    assert!(send("admin-official").status().is_success());
    assert!(!send("unsupported-official").status().is_success());
    assert_eq!(providers::read_provider(&paths, "gui-runtime").unwrap().model, "provider-default");
    worker.join().unwrap();
}

impl GuiRuntimeFixture {
    fn new(upstream: &Server) -> Self {
        Self::with_app(upstream, gui_runtime_test_app())
    }

    fn with_app(upstream: &Server, app: tauri::App<tauri::test::MockRuntime>) -> Self {
        app.manage(crate::codex_gui::GuiState::default());
        app.manage(crate::codex_gui::web::WebEventState::default());
        let paths = resolve_paths(app.handle()).unwrap();
        let mut provider = openai_provider(format!("http://{}/v1", upstream.server_addr()));
        provider.id = "gui-runtime".into();
        provider.kind = ProviderKind::Custom;
        crate::storage::write_json_atomic(
            &paths.providers.join("gui-runtime.json"),
            &serde_json::to_value(provider).unwrap(),
        )
        .unwrap();
        write_state(
            &paths,
            &ManagerStateFile {
                active_provider_id: Some("gui-runtime".into()),
                local_proxy_listen_on_all_interfaces: true,
                local_proxy_lan_api_key: Some("external-key".into()),
                ..Default::default()
            },
        )
        .unwrap();
        let base_url = gui_runtime::ensure_started(app.handle()).unwrap();
        Self {
            app,
            base_url,
        }
    }

    fn speed(&self, thread_id: &str, speed: GuiRequestSpeed) {
        tauri::async_runtime::block_on(gui_runtime::codex_gui_set_request_speed(
            self.app.handle().clone(),
            speed,
            Some(thread_id.into()),
        ))
        .unwrap();
    }

    fn external_listener(&self) -> String {
        let server = Arc::new(Server::http("127.0.0.1:0").unwrap());
        let base = format!("http://{}/v1", server.server_addr());
        let incoming = Arc::clone(&server);
        let app = self.app.handle().clone();
        let handle = thread::spawn(move || {
            for request in incoming.incoming_requests() {
                let app = app.clone();
                thread::spawn(move || handle_request(app, request));
            }
        });
        *runtime().lock().unwrap() = Some(ProxyRuntime {
            server,
            handle: Some(handle),
        });
        base
    }
}

impl Drop for GuiRuntimeFixture {
    fn drop(&mut self) {
        stop_server();
        gui_runtime::shutdown(self.app.handle());
        external_speed::select(ExternalProxySpeed::NORMAL);
    }
}

fn gui_runtime_client() -> Client {
    Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(10))
        .build()
        .unwrap()
}

fn runtime_request(base: &str, id: &str) -> Value {
    gui_runtime_client()
        .post(format!("{base}/responses"))
        .bearer_auth(crate::codex_config::LOCAL_PROXY_TOKEN)
        .header("thread-id", id)
        .json(&json!({"model": "gpt-5.6-sol", "input": id, "stream": false}))
        .send()
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .unwrap()
}

fn runtime_upstream_reply(request: Request, tier: &str) {
    request.respond(Response::from_string(json!({
        "id": uuid::Uuid::new_v4().to_string(), "model": "gpt-5.6-sol", "output": [],
        "service_tier": tier, "usage": {"input_tokens": 8, "output_tokens": 2, "total_tokens": 10}
    }).to_string()).with_header(Header::from_bytes("Content-Type", "application/json").unwrap())).unwrap();
}

#[test]
fn gui_speed_read_failure_leaves_new_threads_usable_without_overwriting_preferences() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let upstream = Server::http("127.0.0.1:0").unwrap();
    let fixture = GuiRuntimeFixture::new(&upstream);
    let app = fixture.app.handle();
    let file = app.path().app_data_dir().unwrap().join("codex-gui-request-speeds.json");
    std::fs::write(&file, b"invalid").unwrap();
    let speed = tauri::async_runtime::block_on(gui_speed::initial(app, None));
    assert_eq!(speed, GuiRequestSpeed::Normal);
    assert_eq!(gui_runtime::service_tier(app, Some("one")), ProxyServiceTier::Default);
    assert!(gui_speed::access(app, Some("one"), Some(GuiRequestSpeed::Fast)).is_err());
    assert_eq!(std::fs::read(&file).unwrap(), b"invalid");
}

#[test]
fn gui_speed_is_copied_at_creation_and_routed_by_request_identity() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    use tauri::async_runtime::block_on;
    use GuiRequestSpeed::{Fast, Normal, Ultrafast};
    let upstream = Server::http("127.0.0.1:0").unwrap();
    let fixture = GuiRuntimeFixture::new(&upstream);
    let app = fixture.app.handle();
    block_on(gui_runtime::codex_gui_set_request_speed(app.clone(), Fast, None)).unwrap();
    let draft = block_on(gui_speed::initial(app, None));
    block_on(gui_runtime::codex_gui_set_request_speed(app.clone(), Ultrafast, None)).unwrap();
    block_on(gui_speed::created(app, "first", draft));
    let source = block_on(gui_speed::initial(app, Some("first")));
    block_on(gui_speed::created(app, "fork", source));
    fixture.speed("first", Ultrafast);
    fixture.speed("route", Fast);
    assert_eq!(gui_runtime::service_tier(app, None), ProxyServiceTier::Default);
    let settings = block_on(gui_runtime::codex_gui_request_settings(app.clone(), Some("fork".into()))).unwrap();
    let snapshot = serde_json::to_value(settings).unwrap();
    assert_eq!(snapshot["threadId"], "fork");
    assert_eq!(snapshot["speed"], "fast");
    let worker = thread::spawn(move || {
        for expected in ["ultrafast", "priority", "default", "priority", "default", "priority"] {
            let mut request = upstream.recv_timeout(Duration::from_secs(10)).unwrap().unwrap();
            let body: Value = serde_json::from_reader(request.as_reader()).unwrap();
            assert_eq!(body["service_tier"], expected);
            runtime_upstream_reply(request, expected);
        }
    });
    runtime_request(&fixture.base_url, "first");
    runtime_request(&fixture.base_url, "fork");
    runtime_request(&fixture.base_url, "unrelated");
    gui_runtime_client().post(format!("{}/responses", fixture.base_url))
        .bearer_auth(crate::codex_config::LOCAL_PROXY_TOKEN)
        .header("session-id", "route")
        .json(&json!({"model": "gpt-5.6-sol", "input": "routed agent", "stream": false}))
        .send().unwrap().error_for_status().unwrap();
    fixture.speed("first", Normal);
    runtime_request(&fixture.base_url, "first");
    runtime_request(&fixture.base_url, "fork");
    worker.join().unwrap();
}

#[test]
fn gui_transport_runs_without_external_proxy_and_keeps_speed_usage_and_polling_independent() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let _guard = GUI_SPEED_TEST_LOCK.lock().unwrap();
    let upstream = Server::http("127.0.0.1:0").unwrap();
    let fixture = GuiRuntimeFixture::new(&upstream);
    assert!(!is_running());
    assert!(!read_state(&resolve_paths(fixture.app.handle()).unwrap()).local_proxy_enabled);
    assert!(fixture.base_url.starts_with("http://127.0.0.1:"));
    assert_eq!(
        gui_runtime::ensure_started(fixture.app.handle()).unwrap(),
        fixture.base_url
    );
    verify_gui_speed_uses_selected_provider(&fixture);
    let (seen_tx, seen) = mpsc::channel();
    let (release, release_rx) = mpsc::channel();
    let upstream_worker = thread::spawn(move || {
        for index in 0..5 {
            let mut request = upstream
                .recv_timeout(Duration::from_secs(10))
                .unwrap()
                .unwrap();
            let body: Value = serde_json::from_reader(request.as_reader()).unwrap();
            let tier = body["service_tier"].as_str().unwrap();
            seen_tx.send(tier.to_owned()).unwrap();
            if index == 0 {
                release_rx.recv_timeout(Duration::from_secs(10)).unwrap();
            }
            runtime_upstream_reply(request, tier);
        }
    });
    let base = fixture.base_url.clone();
    let id = format!("gui-private-{}", uuid::Uuid::new_v4());
    fixture.speed(&id, GuiRequestSpeed::Fast);
    let request_id = id.clone();
    let in_flight = thread::spawn(move || runtime_request(&base, &request_id));
    assert_eq!(
        seen.recv_timeout(Duration::from_secs(10)).unwrap(),
        "priority"
    );
    verify_gui_polling_and_switches(&fixture, &id);
    release.send(()).unwrap();
    assert_eq!(in_flight.join().unwrap()["service_tier"], "priority");
    verify_runtime_requests_and_usage(&fixture, &seen);
    upstream_worker.join().unwrap();
}

fn verify_gui_speed_uses_selected_provider(fixture: &GuiRuntimeFixture) {
    let app = fixture.app.handle();
    fixture.speed("provider", GuiRequestSpeed::Normal);
    let paths = resolve_paths(app).unwrap();
    let mut shared = read_state(&paths);
    let original = shared.clone();
    shared.active_provider_id = Some("unavailable-external-provider".into());
    write_state(&paths, &shared).unwrap();
    fixture.speed("provider", GuiRequestSpeed::Fast);
    let mut provider = providers::read_provider(&paths, "gui-runtime").unwrap();
    provider.fast_mode_enabled = false;
    let file = paths.providers.join("gui-runtime.json");
    crate::storage::write_json_atomic(&file, &serde_json::to_value(&provider).unwrap()).unwrap();
    fixture.speed("provider", GuiRequestSpeed::Normal);
    assert!(
        tauri::async_runtime::block_on(gui_runtime::codex_gui_set_request_speed(
            app.clone(), GuiRequestSpeed::Fast, Some("provider".into()),
        )).is_err()
    );
    provider.fast_mode_enabled = true;
    crate::storage::write_json_atomic(&file, &serde_json::to_value(provider).unwrap()).unwrap();
    write_state(&paths, &original).unwrap();
}

fn verify_gui_polling_and_switches(fixture: &GuiRuntimeFixture, id: &str) {
    let app = fixture.app.handle();
    let external = fixture.external_listener();
    external_speed::select(ExternalProxySpeed::Force(ProxyServiceTier::Priority));
    fixture.speed(id, GuiRequestSpeed::Normal);
    assert_eq!(external_speed::current().override_tier(), Some(ProxyServiceTier::Priority));
    for tier in [ProxyServiceTier::Priority, ProxyServiceTier::Ultrafast, ProxyServiceTier::Default] {
        let choice = ExternalProxySpeed::Force(tier);
        let changed = tauri::async_runtime::block_on(set_local_proxy_service_tier(app.clone(), choice)).unwrap();
        assert_eq!(changed.service_tier, choice);
        assert_eq!(serde_json::to_value(&changed).unwrap()["serviceTier"], tier.as_str());
        assert_proxy_speed_matches_forwarded_requests(tier.as_str());
        let status = tauri::async_runtime::block_on(get_local_proxy_status(app.clone())).unwrap();
        assert!(status.running);
        assert_eq!(status.fast_mode_enabled, tier != ProxyServiceTier::Default);
        assert_eq!(gui_runtime::service_tier(app, Some(id)), ProxyServiceTier::Default);
        let sessions = tauri::async_runtime::block_on(list_proxy_sessions(app.clone())).unwrap();
        assert!(sessions
            .iter()
            .any(|session| session.id == id && session.active_requests == 1));
        tauri::async_runtime::block_on(gui_runtime::codex_gui_request_settings(app.clone(), Some(id.into())))
            .unwrap();
    }
    stop_server();
    assert!(!is_running());
    assert!(tauri::async_runtime::block_on(set_local_proxy_service_tier(
        app.clone(), ExternalProxySpeed::Force(ProxyServiceTier::Ultrafast),
    )).is_err());
    assert!(gui_runtime_client()
        .get(format!("{external}/models"))
        .send()
        .is_err());
    assert_eq!(gui_runtime::service_tier(app, Some(id)), ProxyServiceTier::Default);
}

fn verify_runtime_requests_and_usage(fixture: &GuiRuntimeFixture, seen: &mpsc::Receiver<String>) {
    assert_eq!(
        runtime_request(&fixture.base_url, "gui-normal")["service_tier"],
        "default"
    );
    assert_eq!(
        seen.recv_timeout(Duration::from_secs(10)).unwrap(),
        "default"
    );
    let external = fixture.external_listener();
    external_speed::select(ExternalProxySpeed::Force(ProxyServiceTier::Priority));
    assert_eq!(
        runtime_request(&external, "external-fast")["service_tier"],
        "priority"
    );
    assert_eq!(
        seen.recv_timeout(Duration::from_secs(10)).unwrap(),
        "priority"
    );
    fixture.speed("gui-fast", GuiRequestSpeed::Fast);
    external_speed::select(ExternalProxySpeed::NORMAL);
    assert_eq!(
        runtime_request(&fixture.base_url, "gui-fast")["service_tier"],
        "priority"
    );
    assert_eq!(
        seen.recv_timeout(Duration::from_secs(10)).unwrap(),
        "priority"
    );
    verify_ultrafast_request(fixture, seen);
    let entries = load_token_usage_summary_entries(fixture.app.handle(), 0).unwrap();
    assert_eq!(entries.len(), 5);
    assert_eq!(
        entries
            .iter()
            .map(|entry| entry.total_tokens.unwrap())
            .sum::<u64>(),
        50
    );
    assert_eq!(
        entries
            .iter()
            .filter(|entry| entry.service_tier.as_deref() == Some("priority"))
            .count(),
        3
    );
}

fn verify_ultrafast_request(fixture: &GuiRuntimeFixture, seen: &mpsc::Receiver<String>) {
    let app = fixture.app.handle();
    let settings = tauri::async_runtime::block_on(gui_runtime::codex_gui_set_request_speed(
        app.clone(),
        GuiRequestSpeed::Ultrafast,
        Some("gui-ultrafast".into()),
    ))
    .unwrap();
    assert_eq!(
        serde_json::to_value(settings).unwrap()["speed"],
        "ultrafast"
    );
    assert_eq!(external_speed::current(), ExternalProxySpeed::NORMAL);
    assert_eq!(
        runtime_request(&fixture.base_url, "gui-ultrafast")["service_tier"],
        "ultrafast"
    );
    assert_eq!(
        seen.recv_timeout(Duration::from_secs(10)).unwrap(),
        "ultrafast"
    );
    fixture.speed("gui-ultrafast", GuiRequestSpeed::Normal);
    assert_eq!(gui_runtime::service_tier(app, Some("gui-ultrafast")), ProxyServiceTier::Default);
    assert_eq!(gui_runtime::service_tier(app, Some("gui-fast")), ProxyServiceTier::Priority);
}

#[test]
fn gui_endpoint_is_private_and_cannot_be_used_as_an_external_proxy() {
    let headers = vec![(
        "Authorization".into(),
        format!("Bearer {}", crate::codex_config::LOCAL_PROXY_TOKEN),
    )];
    let gui = "/codex-gui/v1/responses";
    assert!(request_origin_allowed(
        RequestOrigin::Gui,
        gui,
        &headers,
        true
    ));
    assert!(!request_origin_allowed(
        RequestOrigin::Gui,
        gui,
        &headers,
        false
    ));
    assert!(!request_origin_allowed(RequestOrigin::Gui, gui, &[], true));
    assert!(!request_origin_allowed(
        RequestOrigin::Gui,
        "/v1/responses",
        &headers,
        true
    ));
    assert!(!request_origin_allowed(
        RequestOrigin::External,
        gui,
        &headers,
        true
    ));
    assert!(!request_origin_allowed(
        RequestOrigin::External,
        gui,
        &headers,
        false
    ));
    assert!(request_origin_allowed(
        RequestOrigin::External,
        "/v1/responses",
        &headers,
        false
    ));
}
