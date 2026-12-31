use super::super::routing::mock_official;
use super::*;
use crate::codex_gui::auto_switch_settings::{self, GuiAutoSwitchSettings};
use crate::models::{UsageSummary, UsageWindow};
use crate::storage::{save_usage, usage_path, write_json_atomic};

const MAPPED: &str = "gemini-3.6-flash";

fn official_account(fixture: &GuiRuntimeFixture, remaining: f64) -> GuiAccountSelection {
    let app = fixture.app.handle();
    let paths = resolve_paths(app).unwrap();
    let id = gui_image_account(&paths, "eligible@example.test");
    let usage = UsageSummary {
        primary: Some(UsageWindow {
            used_percent: 100.0 - remaining,
            remaining_percent: remaining,
            resets_at: None,
            window_minutes: None,
        }),
        fetched_at: Some(chrono::Utc::now().to_rfc3339()),
        ..Default::default()
    };
    save_usage(&usage_path(&paths, &id), &usage).unwrap();
    let current = account_selection::snapshot(app).unwrap();
    let selected = GuiAccountSelection::Account(id);
    account_selection::compare_and_switch(app, current.revision, &selected)
        .unwrap()
        .unwrap();
    selected
}

fn configure_fallback(fixture: &GuiRuntimeFixture, id: &str, model: Option<&str>, mode: &str) {
    let app = fixture.app.handle();
    let root = app.path().app_data_dir().unwrap();
    let revision = auto_switch_settings::snapshot(app).unwrap().revision;
    write_json_atomic(
        &root.join("codex-gui-auto-switch.json"),
        &json!({
            "revision":revision+1,"enabled":true,"mode":mode,
            "fallbackProviderId":id,"fallbackModel":model
        }),
    )
    .unwrap();
}

fn exhaust(server: &Server) -> Value {
    let mut request = receive(server);
    let sent = serde_json::from_slice(&read_test_upstream_body(&mut request)).unwrap();
    quota_reply(request);
    sent
}

fn quota_reply(request: Request) {
    request
        .respond(
            Response::from_string(
                json!({"error":{"type":"usage_limit_reached","message":"Quota exceeded"}})
                    .to_string(),
            )
            .with_status_code(429)
            .with_header(Header::from_bytes("Content-Type", "application/json").unwrap()),
        )
        .unwrap();
}

fn stale(base: &str, model: &str) {
    stale_turn(base, json!({"model":model, "input":"old selection"}));
}

fn stale_turn(base: &str, mut body: Value) {
    let response = post(base, &body);
    assert_eq!(response.status(), 400);
    let value: Value = response.json().unwrap();
    assert_eq!(value["error"]["code"], "model_unavailable_for_account");
    assert_eq!(
        value["error"]["message"],
        "client.chat.modelUnavailableForAccount"
    );
    let mut socket = connect(base, GUI_TOKEN).unwrap();
    body["type"] = json!("response.create");
    if body["input"].is_string() {
        body["input"] = follow_up();
    }
    send(&mut socket, body);
    let event = read(&mut socket);
    assert_eq!(event["type"], "error");
    assert_eq!(event["status"], 400);
    assert_eq!(event["error"]["code"], "model_unavailable_for_account");
}

#[test]
fn pinned_vision_does_not_rewrite_stale_models_after_a_manual_switch() {
    use super::images::chat_image;
    use crate::local_proxy::gui_images::codex_gui_set_image_input_account;
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let official = Server::http("127.0.0.1:0").unwrap();
    let managed = Server::http("127.0.0.1:0").unwrap();
    let (fixture, id) = managed_fixture(&managed);
    let listener = mock_official(&fixture, &official, RequestOrigin::Gui);
    let app = fixture.app.handle();
    let paths = resolve_paths(app).unwrap();
    let studio = AggregateTestServer::status(200);
    gui_image_provider(&paths, &studio.url);
    tauri::async_runtime::block_on(codex_gui_set_image_input_account(
        app.clone(),
        gui_provider_selection("read-images"),
    ))
    .unwrap();
    let vision = |model: &str| {
        let before = studio.calls();
        assert!(post(&listener.address, &chat_image(model))
            .status()
            .is_success());
        assert_eq!(studio.calls(), before + 1);
        assert_eq!(
            studio.requests.lock().unwrap()[before].1["model"],
            "read-images"
        );
    };
    let selected = official_account(&fixture, 80.);
    for model in ["gemini-3.1-flash-image", "claude-test"] {
        stale_turn(&listener.address, chat_image(model));
    }
    assert_eq!(studio.calls(), 0);
    assert_eq!(account_selection::read(app).unwrap(), selected);
    vision(MODEL);
    let (fixed, aggregate) = ordinary_routes(&paths, &studio);
    for selection in [fixed, aggregate] {
        account_selection::switch_account(app, GuiAccountSelection::Provider(id.clone())).unwrap();
        let before = studio.calls();
        stale_turn(&listener.address, chat_image(MODEL));
        account_selection::switch_account(app, selection.clone()).unwrap();
        stale_turn(&listener.address, chat_image("gemini-test"));
        assert_eq!(account_selection::read(app).unwrap(), selection);
        assert_eq!(studio.calls(), before);
        vision("claude-test");
    }
    assert!(managed.try_recv().unwrap().is_none());
    assert!(official.try_recv().unwrap().is_none());
}

#[test]
fn manual_switches_reject_stale_turns_before_refresh_or_fallback_and_allow_reselection() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let official = Server::http("127.0.0.1:0").unwrap();
    let managed = Server::http("127.0.0.1:0").unwrap();
    let (fixture, id) = managed_fixture(&managed);
    let listener = mock_official(&fixture, &official, RequestOrigin::Gui);
    let app = fixture.app.handle();
    configure_fallback(&fixture, &id, Some(MAPPED), "sequential");
    stale(&listener.address, MODEL);
    let selected = official_account(&fixture, 0.);
    for model in ["gemini-test", "claude-opus-5-5-high"] {
        stale(&listener.address, model);
    }
    assert_eq!(account_selection::read(app).unwrap(), selected);
    assert!(official.try_recv().unwrap().is_none());
    assert!(managed.try_recv().unwrap().is_none());
    official_account(&fixture, 80.);
    let worker = thread::spawn(move || {
        let mut request = receive(&official);
        let body: Value = serde_json::from_slice(&read_test_upstream_body(&mut request)).unwrap();
        runtime_upstream_reply(request, "default");
        body
    });
    assert!(
        post(&listener.address, &json!({"model":MODEL,"input":"ok"}))
            .status()
            .is_success()
    );
    assert_eq!(worker.join().unwrap()["model"], MODEL);
    assert!(managed.try_recv().unwrap().is_none());
}

#[test]
fn quota_switch_applies_the_named_model_once_and_manual_reselection_never_inherits_it() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let official = Server::http("127.0.0.1:0").unwrap();
    let managed = Server::http("127.0.0.1:0").unwrap();
    let (fixture, id) = managed_fixture(&managed);
    let listener = mock_official(&fixture, &official, RequestOrigin::Gui);
    let app = fixture.app.handle();
    let selected = official_account(&fixture, 80.);
    configure_fallback(&fixture, &id, Some(MAPPED), "sequential");
    let worker = thread::spawn(move || {
        assert_eq!(exhaust(&official)["model"], MODEL);
        for _ in 0..2 {
            let wire = reply(&managed, json!([{"text":"done"}]));
            assert_eq!(wire["model"], "gemini-3.6-flash-high");
        }
        (official, managed)
    });
    let body = json!({"model":MODEL,"input":"test","reasoning":{"effort":"xhigh"},"reasoning_effort":"max"});
    let response = post(&listener.address, &body);
    assert!(response.headers().get("x-models-etag").is_none());
    let status = response.status();
    let result: Value = response.json().unwrap();
    assert!(status.is_success(), "{status}: {result}");
    assert_eq!(result["model"], MAPPED);
    assert_eq!(account_selection::read(app).unwrap(), selected);
    configure_fallback(&fixture, &id, Some(MAPPED), "concurrent");
    let mut socket = connect(&listener.address, GUI_TOKEN).unwrap();
    let result = turn(&fixture, Some(&mut socket), body);
    assert_eq!(result["model"], MAPPED);
    let (official, managed) = worker.join().unwrap();
    account_selection::switch_account(app, GuiAccountSelection::Provider(id)).unwrap();
    stale(&listener.address, MODEL);
    assert!(official.try_recv().unwrap().is_none());
    assert!(managed.try_recv().unwrap().is_none());
}

#[test]
fn legacy_or_unavailable_fallback_never_substitutes_the_first_model() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let official = Server::http("127.0.0.1:0").unwrap();
    let managed = Server::http("127.0.0.1:0").unwrap();
    let (fixture, id) = managed_fixture(&managed);
    let listener = mock_official(&fixture, &official, RequestOrigin::Gui);
    let app = fixture.app.handle();
    let selected = official_account(&fixture, 80.);
    let provider = providers::read_provider(&resolve_paths(app).unwrap(), &id).unwrap();
    for model in [
        None,
        Some("gemini-nano-banana-3"),
        Some("gone"),
        Some(MAPPED),
    ] {
        let settings = GuiAutoSwitchSettings {
            fallback_provider_id: Some(id.clone()),
            fallback_model: model.map(String::from),
            ..Default::default()
        };
        assert_eq!(
            settings.validate_fallback(&provider).is_ok(),
            model == Some(MAPPED)
        );
    }
    configure_fallback(&fixture, &id, None, "sequential");
    let worker = thread::spawn(move || {
        assert_eq!(exhaust(&official)["model"], MODEL);
        assert!(official
            .recv_timeout(Duration::from_millis(200))
            .unwrap()
            .is_none());
    });
    let response = post(&listener.address, &json!({"model":MODEL,"input":"go"}));
    assert_eq!(response.status(), 429);
    worker.join().unwrap();
    assert!(managed.try_recv().unwrap().is_none());
    assert_eq!(account_selection::read(app).unwrap(), selected);
}

fn ordinary_routes(
    paths: &Paths,
    server: &AggregateTestServer,
) -> (GuiAccountSelection, GuiAccountSelection) {
    let mut group = aggregate_test_target(&[&server.url, &server.url]);
    group.config.model = "claude-test".into();
    for provider in &mut group.profiles {
        provider.model_selection_controlled_by_codex = false;
        provider.models.push("claude-test".into());
        group
            .config
            .member_models
            .insert(provider.id.clone(), provider.model.clone());
        write_json_atomic(
            &paths.providers.join(format!("{}.json", provider.id)),
            &serde_json::to_value(&provider).unwrap(),
        )
        .unwrap();
    }
    crate::aggregate_api::write_configs(paths, &[group.config.clone()]).unwrap();
    (
        GuiAccountSelection::Provider(group.profiles[0].id.clone()),
        GuiAccountSelection::Aggregate(group.config.id),
    )
}

#[test]
fn fixed_and_aggregate_aliases_survive_but_a_known_stale_managed_draft_cannot_be_rewritten() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let managed = Server::http("127.0.0.1:0").unwrap();
    let (fixture, id) = managed_fixture(&managed);
    let app = fixture.app.handle();
    let upstream = AggregateTestServer::status(200);
    let (fixed, aggregate) = ordinary_routes(&resolve_paths(app).unwrap(), &upstream);
    let send_alias = |name: &str| {
        let response = post(&fixture.base_url, &json!({"model":name,"input":"allowed"}));
        assert!(
            response.status().is_success(),
            "{}",
            response.text().unwrap()
        );
    };
    for selection in [fixed, aggregate] {
        account_selection::switch_account(app, GuiAccountSelection::Provider(id.clone())).unwrap();
        account_selection::switch_account(app, selection.clone()).unwrap();
        let before = upstream.calls();
        for name in ["gemini-test", "claude-opus-5-5-max", "gemini-3.6-flash"] {
            stale(&fixture.base_url, name);
        }
        assert_eq!(upstream.calls(), before);
        // An advertised alias also present on the previous account is valid.
        send_alias("claude-test");
        send_alias("gemini-custom-alias");
        assert_eq!(upstream.calls(), before + 2);
        // A new manual selection is a new revision, not another stale request.
        account_selection::switch_account(app, selection).unwrap();
        send_alias("gemini-test");
        assert_eq!(upstream.calls(), before + 3);
    }
    assert!(upstream
        .requests
        .lock()
        .unwrap()
        .iter()
        .all(|(_, body)| body["model"] == "shared-model"));
    assert!(managed.try_recv().unwrap().is_none());
}

#[test]
fn quota_retry_cannot_turn_a_manual_switch_into_an_automatic_mapping() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let official = Server::http("127.0.0.1:0").unwrap();
    let managed = Server::http("127.0.0.1:0").unwrap();
    let (fixture, id) = managed_fixture(&managed);
    let listener = mock_official(&fixture, &official, RequestOrigin::Gui);
    let app = fixture.app.handle();
    official_account(&fixture, 80.);
    configure_fallback(&fixture, &id, Some(MAPPED), "sequential");
    let url = listener.address.clone();
    let worker = thread::spawn(move || post(&url, &json!({"model":MODEL,"input":"go"})));
    let mut pending = receive(&official);
    let body: Value = serde_json::from_slice(&read_test_upstream_body(&mut pending)).unwrap();
    assert_eq!(body["model"], MODEL);
    account_selection::switch_account(app, GuiAccountSelection::Provider(id)).unwrap();
    quota_reply(pending);
    let response = worker.join().unwrap();
    assert_eq!(response.status(), 400);
    assert_eq!(
        response.json::<Value>().unwrap()["error"]["code"],
        "model_unavailable_for_account"
    );
    assert!(official.try_recv().unwrap().is_none());
    assert!(managed.try_recv().unwrap().is_none());
}

#[test]
fn gui_saves_the_explicit_fallback_and_can_disable_an_unmapped_legacy_selection() {
    use auto_switch_settings::{
        codex_gui_auto_switch_settings, codex_gui_set_auto_switch_settings,
    };
    use tauri::async_runtime::block_on;
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let server = Server::http("127.0.0.1:0").unwrap();
    let (fixture, id) = managed_fixture(&server);
    let app = fixture.app.handle();
    let save = |settings| block_on(codex_gui_set_auto_switch_settings(app.clone(), settings));
    let read = || block_on(codex_gui_auto_switch_settings(app.clone())).unwrap();
    configure_fallback(&fixture, &id, None, "sequential");
    let mut settings = read();
    assert!(settings.enabled);
    assert!(save(settings.clone()).is_err());
    settings.enabled = false;
    save(settings.clone()).unwrap();
    assert_eq!(read(), settings);
    settings.enabled = true;
    settings.fallback_model = Some("gemini-nano-banana-3".into());
    assert!(save(settings.clone()).is_err());
    settings.fallback_model = Some(MAPPED.into());
    save(settings.clone()).unwrap();
    assert_eq!(read(), settings);
    assert!(server.try_recv().unwrap().is_none());
}

#[test]
fn mixed_openai_relay_keeps_declared_models_on_gui_and_external_websockets() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let server = Server::http("127.0.0.1:0").unwrap();
    let fixture = GuiRuntimeFixture::new(&server);
    let paths = resolve_paths(fixture.app.handle()).unwrap();
    let mut provider = providers::read_provider(&paths, "gui-runtime").unwrap();
    provider.kind = ProviderKind::OpenAi;
    provider
        .models
        .extend(["gemini-3-flash".into(), "claude-test".into()]);
    write_json_atomic(
        &paths.providers.join("gui-runtime.json"),
        &serde_json::to_value(&provider).unwrap(),
    )
    .unwrap();
    let local = configure(&fixture);
    for (url, token) in [(&fixture.base_url, GUI_TOKEN), (&local, "external-key")] {
        for (index, model) in ["gemini-3-flash", "claude-test", "gpt-5.4"]
            .iter()
            .enumerate()
        {
            let mut client = connect_thread(url, token, model).unwrap();
            let mut body = create(None, follow_up());
            body["model"] = json!(model);
            send(&mut client, body);
            let mut upstream = accept(&server, "sk-upstream");
            let sent = read(&mut upstream);
            assert_eq!(sent["model"], *model);
            assert_eq!(sent["input"], follow_up());
            finish(&mut upstream, &mut client, index + 1);
        }
    }
}
