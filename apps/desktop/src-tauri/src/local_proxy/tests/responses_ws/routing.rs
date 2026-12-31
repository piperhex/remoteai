//! Route and identity changes are decided with the complete conversation, before transport.
use super::*;

#[test]
fn agent_hub_relays_mixed_upstream_catalogs_without_substituting_the_default() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let server = Server::http("127.0.0.1:0").unwrap();
    let fixture = GuiRuntimeFixture::new(&server);
    let paths = resolve_paths(fixture.app.handle()).unwrap();
    let mut provider = providers::read_provider(&paths, "gui-runtime").unwrap();
    provider.kind = ProviderKind::OpenAi;
    let models = ["gemini-3-flash", "claude-test"];
    provider.models.extend(models.map(str::to_owned));
    crate::storage::write_json_atomic(
        &paths.providers.join("gui-runtime.json"),
        &serde_json::to_value(&provider).unwrap(),
    )
    .unwrap();
    configure(&fixture);
    for (index, model) in models.into_iter().enumerate() {
        let mut client = connect_thread(&fixture.base_url, GUI_TOKEN, model).unwrap();
        let mut turn = create(None, follow_up());
        turn["model"] = json!(model);
        send(&mut client, turn);
        let mut upstream = accept(&server, "sk-upstream");
        let sent = read(&mut upstream);
        assert_eq!(sent["model"], model);
        assert_eq!(sent["input"], follow_up());
        finish(&mut upstream, &mut client, index + 1);
    }
}

#[test]
fn pinned_image_input_keeps_its_own_upstream_until_the_setting_changes() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let chat = Server::http("127.0.0.1:0").unwrap();
    let studio = Server::http("127.0.0.1:0").unwrap();
    let fixture = GuiRuntimeFixture::new(&chat);
    configure(&fixture);
    let app = fixture.app.handle();
    let paths = resolve_paths(app).unwrap();
    gui_image_provider(&paths, &format!("http://{}/v1", studio.server_addr()));
    let pin = |selection| {
        tauri::async_runtime::block_on(gui_images::codex_gui_set_image_input_account(
            app.clone(),
            selection,
        ))
        .unwrap()
    };
    pin(gui_provider_selection("read-images"));
    let mut client = connect(&fixture.base_url, GUI_TOKEN).unwrap();
    send(&mut client, create(None, question()));
    let mut images = accept(&studio, "sk-upstream");
    assert_eq!(read(&mut images)["model"], "read-images");
    finish(&mut images, &mut client, 1);
    send(&mut client, create(Some("resp_1"), follow_up()));
    let delta = read(&mut images);
    assert_eq!(delta["previous_response_id"], "resp_1");
    assert_eq!(delta["input"], follow_up());
    finish(&mut images, &mut client, 2);
    pin(gui_images::ImageSelection::Chat);
    send(&mut client, create(Some("resp_2"), follow_up()));
    let mut normal = accept(&chat, "sk-upstream");
    let full = read(&mut normal);
    assert_eq!(full["model"], MODEL);
    assert!(full.get("previous_response_id").is_none());
    assert_eq!(full["input"][0], question()[0]);
    assert_eq!(full["input"].as_array().unwrap().len(), 5);
    finish(&mut normal, &mut client, 3);
}

pub(super) struct OfficialListener {
    pub(super) address: String,
    runtime: Option<ProxyRuntime>,
}

impl OfficialListener {
    /// Register the ephemeral port just like the regular listener. The fixture owns shutdown.
    pub(super) fn install(mut self) -> String {
        let mut current = runtime().lock().unwrap();
        assert!(current.is_none());
        *current = self.runtime.take();
        self.address.clone()
    }
}

impl Drop for OfficialListener {
    fn drop(&mut self) {
        if let Some(runtime) = self.runtime.take() {
            stop_proxy_runtime(runtime);
        }
    }
}

pub(super) fn mock_official(
    fixture: &GuiRuntimeFixture,
    upstream: &Server,
    origin: RequestOrigin,
) -> OfficialListener {
    let endpoint = format!("http://{}", upstream.server_addr());
    let server = Arc::new(Server::http("127.0.0.1:0").unwrap());
    let prefix = match origin {
        RequestOrigin::Gui => "/codex-gui",
        RequestOrigin::External => "",
    };
    let address = format!("http://{}{prefix}/v1", server.server_addr());
    let app = fixture.app.handle().clone();
    let incoming = server.clone();
    let handle = thread::spawn(move || {
        // The CLI may open a separate connection after prewarming. Install the
        // thread-local official URL on every worker, for its entire lifetime.
        for request in incoming.incoming_requests() {
            let listener = Arc::downgrade(&incoming);
            let endpoint = endpoint.clone();
            let app = app.clone();
            thread::spawn(move || {
                let _mock = AggregateOfficialUpstream::set(&endpoint);
                serve_request(app, request, origin, listener);
            });
        }
    });
    OfficialListener {
        address,
        runtime: Some(ProxyRuntime {
            server,
            handle: Some(handle),
        }),
    }
}

#[test]
fn official_concurrent_reassignment_rebuilds_and_never_replays_after_created() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let server = Server::http("127.0.0.1:0").unwrap();
    let fixture = GuiRuntimeFixture::new(&server);
    let paths = resolve_paths(fixture.app.handle()).unwrap();
    let first = gui_image_account(&paths, "first@example.test");
    let second = gui_image_account(&paths, "second@example.test");
    let mut state = enabled_concurrent_priority_state();
    crate::storage::change_concurrent_account_routing(
        &mut state,
        true,
        "WebSocket reassignment test",
    );
    state.active_account_id = Some(first.clone());
    state.disabled_account_ids = vec![second];
    write_state(&paths, &state).unwrap();
    assert!(read_state(&paths).concurrent_account_routing_enabled);
    set(&fixture, Scope::Local, true);
    let listener = mock_official(&fixture, &server, RequestOrigin::External);
    let mut client = connect(&listener.address, GUI_TOKEN).unwrap();
    send(&mut client, create(None, follow_up()));
    let mut a = accept(&server, "test-token-first@example.test");
    assert_eq!(read(&mut a)["input"], follow_up());
    finish(&mut a, &mut client, 1);
    send(&mut client, create(Some("resp_1"), follow_up()));
    assert_eq!(read(&mut a)["previous_response_id"], "resp_1");
    finish(&mut a, &mut client, 2);

    state.disabled_account_ids = vec![first];
    write_state(&paths, &state).unwrap();
    send(&mut client, create(Some("resp_2"), follow_up()));
    let mut b = accept(&server, "test-token-second@example.test");
    let request = read(&mut b);
    assert!(request.get("previous_response_id").is_none());
    assert_eq!(request["input"].as_array().unwrap().len(), 5);
    finish(&mut b, &mut client, 3);
    send(&mut client, create(Some("resp_3"), follow_up()));
    assert_eq!(read(&mut b)["previous_response_id"], "resp_3");
    send(&mut b, events(4, false)[0].clone());
    drop(b);
    let mut event = read(&mut client);
    if event["type"] == "response.created" {
        event = read(&mut client);
    }
    assert_eq!(event["status"], 400);
    assert_eq!(event["error"]["code"], "upstream_disconnected");
    assert!(server
        .recv_timeout(Duration::from_millis(350))
        .unwrap()
        .is_none());
}

#[test]
fn existing_lan_socket_cannot_bypass_spending_limits_or_reuse_another_clients_history() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let server = Server::http("127.0.0.1:0").unwrap();
    let fixture = GuiRuntimeFixture::new(&server);
    let local = configure(&fixture);
    let mut client = connect(&local, "external-key").unwrap();
    let mut other = connect(&local, "external-key").unwrap();
    send(&mut client, create(None, question()));
    let mut upstream = accept(&server, "sk-upstream");
    read(&mut upstream);
    finish(&mut upstream, &mut client, 1);
    send(&mut other, create(Some("resp_1"), follow_up()));
    assert_eq!(
        read(&mut other)["error"]["code"],
        "previous_response_not_found"
    );
    let quota: Value = gui_runtime_client()
        .get(format!("{local}/codex-switch/quota"))
        .bearer_auth("external-key")
        .send()
        .unwrap()
        .json()
        .unwrap();
    assert_eq!(quota["usedTokens"], 10);
    let paths = resolve_paths(fixture.app.handle()).unwrap();
    let mut state = read_state(&paths);
    lan_keys::migrate_legacy_key(&mut state);
    state.local_proxy_lan_api_keys[0].quota_usd = Some(0.0);
    write_state(&paths, &state).unwrap();
    assert_eq!(connect(&local, "external-key").unwrap_err(), 429);
    send(&mut client, create(Some("resp_1"), follow_up()));
    assert_eq!(read(&mut client)["error"]["code"], "quota_exceeded");
    assert!(server
        .recv_timeout(Duration::from_millis(200))
        .unwrap()
        .is_none());
}
