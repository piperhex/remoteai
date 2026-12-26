use super::*;
use tauri::async_runtime::block_on;

fn post(base: &str, id: &str) -> Value {
    gui_runtime_client()
        .post(format!("{base}/responses"))
        .bearer_auth(crate::codex_config::LOCAL_PROXY_TOKEN)
        .header("thread-id", id)
        .json(&request())
        .send()
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .unwrap()
}

pub(super) fn set_upload(fixture: &GuiRuntimeFixture, id: &str, enabled: bool) {
    let paths = resolve_paths(fixture.app.handle()).unwrap();
    let mut provider = providers::read_provider(&paths, id).unwrap();
    provider.image_upload_enabled = Some(enabled);
    crate::storage::write_json_atomic(
        &paths.providers.join(format!("{id}.json")),
        &serde_json::to_value(provider).unwrap(),
    )
    .unwrap();
}

pub(super) fn cleanup_cache(fixture: &GuiRuntimeFixture) {
    let cache = fixture.app.path().app_cache_dir().unwrap();
    assert_eq!(
        cache.file_name().unwrap().to_str(),
        Some(fixture.app.config().identifier.as_str())
    );
    if cache.exists() {
        fs::remove_dir_all(cache).unwrap();
    }
}

#[test]
fn both_http_listeners_honor_live_changes_keep_usage_and_poll_while_uploading() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let (started, waiting) = mpsc::channel();
    let (release, released) = mpsc::channel();
    let upstream = Mock::new(move |index, call| {
        if call.path.ends_with("/files") {
            started.send(()).unwrap();
            released.recv_timeout(Duration::from_secs(8)).unwrap();
        }
        standard_reply(index, call)
    });
    let fixture = GuiRuntimeFixture::new(&upstream.server);
    let app = fixture.app.handle();
    let external = fixture.external_listener();
    post(&external, "external-before");
    set_upload(&fixture, "gui-runtime", true);
    let base = fixture.base_url.clone();
    let in_flight = thread::spawn(move || post(&base, "gui-upload"));
    waiting.recv_timeout(Duration::from_secs(5)).unwrap();
    for _ in 0..3 {
        assert!(
            block_on(get_local_proxy_status(app.clone()))
                .unwrap()
                .running
        );
        let sessions = block_on(list_proxy_sessions(app.clone())).unwrap();
        assert!(sessions
            .iter()
            .any(|s| s.id == "gui-upload" && s.active_requests == 1));
        block_on(gui_runtime::codex_gui_request_settings(app.clone(), None)).unwrap();
        let providers = block_on(providers::list_providers(app.clone())).unwrap();
        assert!(providers
            .iter()
            .any(|p| p.id == "gui-runtime" && p.image_upload_enabled));
    }
    release.send(()).unwrap();
    assert_eq!(in_flight.join().unwrap()["usage"]["total_tokens"], 10);
    post(&external, "external-after");
    set_upload(&fixture, "gui-runtime", false);
    post(&fixture.base_url, "gui-after");
    assert_eq!(
        upstream.paths(),
        [
            "/v1/responses",
            "/v1/files",
            "/v1/responses",
            "/v1/responses",
            "/v1/responses"
        ]
    );
    let calls = upstream.calls();
    assert_eq!(first_image(&calls[0]), image(PNG));
    assert_eq!(first_image(&calls[2])["file_id"], "file-1");
    assert_eq!(first_image(&calls[3])["file_id"], "file-1");
    assert_eq!(first_image(&calls[4]), image(PNG));
    let entries = load_token_usage_summary_entries(app, 0).unwrap();
    assert_eq!(entries.len(), 4);
    assert_eq!(
        entries
            .iter()
            .filter_map(|entry| entry.total_tokens)
            .sum::<u64>(),
        40
    );
    cleanup_cache(&fixture);
}

#[test]
fn gui_pinned_image_route_selects_credentials_before_upload() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let chat = Mock::new(standard_reply);
    let studio = Mock::new(standard_reply);
    let fixture = GuiRuntimeFixture::new(&chat.server);
    let app = fixture.app.handle();
    let paths = resolve_paths(app).unwrap();
    let mut profile = gui_image_provider(&paths, &studio.url());
    profile.api_key = "studio-key".into();
    profile.image_upload_enabled = Some(true);
    crate::storage::write_json_atomic(
        &paths.providers.join("studio.json"),
        &serde_json::to_value(profile).unwrap(),
    )
    .unwrap();
    block_on(gui_images::codex_gui_set_image_input_account(
        app.clone(),
        gui_provider_selection("read-images"),
    ))
    .unwrap();
    post(&fixture.base_url, "pinned");
    assert!(chat.calls().is_empty());
    assert_eq!(studio.paths(), ["/v1/files", "/v1/responses"]);
    let calls = studio.calls();
    for call in &calls {
        assert_eq!(call.header("authorization"), Some("Bearer studio-key"));
    }
    assert_eq!(calls[1].json()["model"], "read-images");
    assert_eq!(first_image(&calls[1])["file_id"], "file-0");
    block_on(gui_images::codex_gui_set_image_input_account(
        app.clone(),
        gui_images::ImageSelection::Chat,
    ))
    .unwrap();
    post(&fixture.base_url, "unpin");
    assert_eq!(chat.paths(), ["/v1/responses"]);
    assert_eq!(first_image(&chat.calls()[0]), image(PNG));
    cleanup_cache(&fixture);
}

#[test]
fn provider_save_and_reopen_preserves_the_preference_and_older_clients_cannot_clear_it() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let app = gui_runtime_test_app();
    let handle = app.handle().clone();
    let paths = resolve_paths(&handle).unwrap();
    let upstream = Mock::new(standard_reply);
    let mut input = json!({"kind":"custom","name":"Images","baseUrl":upstream.url(),"apiKey":"test-only",
        "model":MODEL,"models":[MODEL],"apiFormat":"openaiResponses"});
    let save = |value: &Value| {
        block_on(providers::save_provider(
            handle.clone(),
            serde_json::from_value(value.clone()).unwrap(),
        ))
        .unwrap()
    };
    let first = save(&input);
    assert!(!first.image_upload_enabled);
    input["id"] = json!(first.id);
    input.as_object_mut().unwrap().remove("apiKey");
    input["imageUploadEnabled"] = json!(true);
    let enabled = save(&input);
    assert!(enabled.image_upload_enabled);
    let before = providers::load_or_init_provider_field_modified_at(&paths, &enabled.id).unwrap();
    input.as_object_mut().unwrap().remove("imageUploadEnabled");
    input["name"] = json!("renamed");
    assert!(save(&input).image_upload_enabled);
    let after = providers::load_or_init_provider_field_modified_at(&paths, &enabled.id).unwrap();
    assert_eq!(after.image_upload_enabled, before.image_upload_enabled);
    let stored = providers::read_provider(&paths, &enabled.id).unwrap();
    assert_eq!(stored.image_upload_enabled, Some(true));
    assert_eq!(stored.api_key, "test-only");
    input["imageUploadEnabled"] = json!(false);
    assert!(!save(&input).image_upload_enabled);
    assert_eq!(
        providers::read_provider(&paths, &enabled.id)
            .unwrap()
            .image_upload_enabled,
        Some(false)
    );
    input["imageUploadEnabled"] = json!(true);
    assert!(save(&input).image_upload_enabled);
    input.as_object_mut().unwrap().remove("imageUploadEnabled");
    input["baseUrl"] = json!(format!("{}/new-service/v1", upstream.url()));
    input["apiKey"] = json!("new-test-key");
    assert!(!save(&input).image_upload_enabled);
    assert!(upstream.calls().is_empty());
}
