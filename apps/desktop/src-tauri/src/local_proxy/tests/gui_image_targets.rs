fn gui_image_provider(paths: &Paths, url: &str) -> ProviderProfile {
    let mut provider = openai_provider(url.into());
    provider.kind = ProviderKind::Custom;
    provider.name = "Image Studio".into();
    provider.id = "studio".into();
    provider.model = "text-model".into();
    provider.models = vec!["text-model".into(), "read-images".into(), "draw".into()];
    provider.image_input_models = vec!["read-images".into()];
    provider.model_api_formats =
        [("read-images".into(), ProviderApiFormat::OpenaiResponses)].into();
    crate::storage::write_json_atomic(
        &paths.providers.join("studio.json"),
        &serde_json::to_value(&provider).unwrap(),
    )
    .unwrap();
    provider
}

fn gui_provider_selection(model: &str) -> gui_images::ImageSelection {
    gui_images::ImageSelection::Provider {
        id: "studio".into(),
        model: model.into(),
    }
}

fn gui_response_fixture(
    handle: &tauri::AppHandle<tauri::test::MockRuntime>,
    input: Value,
) -> UpstreamPayload {
    let body = json!({"input": input, "model": "text-model"});
    handle_proxy_request(
        handle,
        &Method::Post,
        "/codex-gui/v1/responses",
        &[],
        serde_json::to_vec(&body).unwrap(),
        None,
        None,
    )
    .unwrap()
}

fn gui_image_input() -> Value {
    json!([{"role":"user","content":[{"type":"input_image","image_url":"data:image/png;base64,AA=="},
        {"type":"input_text","text":"read this"}]}])
}

fn pin_gui_image_provider(handle: &tauri::AppHandle<tauri::test::MockRuntime>) {
    use crate::local_proxy::gui_images::*;
    use tauri::async_runtime::block_on;
    block_on(codex_gui_set_image_account(
        handle.clone(),
        gui_provider_selection("draw"),
    ))
    .unwrap();
    block_on(codex_gui_set_image_input_account(
        handle.clone(),
        gui_provider_selection("read-images"),
    ))
    .unwrap();
    let wire =
        serde_json::to_value(block_on(codex_gui_image_settings(handle.clone())).unwrap()).unwrap();
    assert_eq!(
        wire["providers"],
        json!([{"id":"studio","name":"Image Studio",
        "models":["text-model","read-images","draw"], "imageInputModels":["read-images"]}])
    );
    assert_eq!(wire["selection"]["model"], "draw");
    assert_eq!(wire["inputSelection"]["model"], "read-images");
}

#[test]
fn gui_image_provider_and_model_are_explicit_for_both_routes_without_changing_chat() {
    use crate::local_proxy::gui_images::*;
    use tauri::async_runtime::block_on;
    let app = breakdown_responsiveness_test_app();
    let handle = app.handle();
    let paths = resolve_paths(handle).unwrap();
    let root = paths.state_file.parent().unwrap();
    let chat = AggregateTestServer::status(200);
    let _upstream = AggregateOfficialUpstream::set(&chat.url);
    let chat_id = gui_image_account(&paths, "chat@example.test");
    let studio = AggregateTestServer::new(200, "{}", vec![("x-models-etag", "studio")]);
    gui_image_provider(&paths, &studio.url);
    crate::storage::write_json_atomic(
        &root.join("codex-gui-account.json"),
        &json!({"kind":"account","id":chat_id}),
    )
    .unwrap();
    pin_gui_image_provider(handle);
    for operation in ["generations", "edits"] {
        let payload =
            image_fixture_request(handle, &format!("/codex-gui/v1/images/{operation}")).unwrap();
        assert_eq!(payload.status, 200);
        read_upstream_payload(payload);
    }
    let payload = gui_response_fixture(handle, gui_image_input());
    assert_eq!(payload.status, 200);
    assert!(header_value(&payload.response_headers, "x-models-etag").is_none());
    read_upstream_payload(payload);
    let requests = studio.requests.lock().unwrap().clone();
    assert_eq!(requests.len(), 3);
    assert_eq!(requests[0].1["model"], "draw");
    assert_eq!(requests[1].1["model"], "draw");
    assert_eq!(requests[2].1["model"], "read-images");
    assert_eq!(requests[2].1["input"], gui_image_input());
    assert_eq!(chat.calls(), 0);
    read_upstream_payload(gui_response_fixture(handle, json!("mention input_image")));
    assert_eq!(chat.calls(), 1);
    block_on(codex_gui_set_image_input_account(
        handle.clone(),
        ImageSelection::Chat,
    ))
    .unwrap();
    assert_gui_chat_image_input(handle, &chat_id);
    assert_eq!(studio.calls(), 3);
    fs::remove_dir_all(root).unwrap();
}

fn assert_gui_invalid_provider_models(handle: &tauri::AppHandle<tauri::test::MockRuntime>) {
    use crate::local_proxy::gui_images::*;
    use tauri::async_runtime::block_on;
    for name in ["", "unknown", "draw", "text-model", "read-images\r\n"] {
        let result = block_on(codex_gui_set_image_input_account(
            handle.clone(),
            gui_provider_selection(name),
        ));
        assert_eq!(
            result.unwrap_err(),
            "client.imageGeneration.inputUnavailable"
        );
    }
    for name in ["", "unknown", "draw\n"] {
        assert!(block_on(codex_gui_set_image_account(
            handle.clone(),
            gui_provider_selection(name)
        ))
        .is_err());
    }
}

#[test]
fn gui_image_stale_provider_and_ineligible_models_never_revert_to_chat() {
    let app = breakdown_responsiveness_test_app();
    let handle = app.handle();
    let paths = resolve_paths(handle).unwrap();
    let root = paths.state_file.parent().unwrap();
    let server = AggregateTestServer::status(200);
    gui_image_provider(&paths, &server.url);
    crate::storage::write_json_atomic(
        &root.join("codex-gui-account.json"),
        &json!({"kind":"provider","id":"studio"}),
    )
    .unwrap();
    assert_gui_invalid_provider_models(handle);
    pin_gui_image_provider(handle);
    let mut profile = gui_image_provider(&paths, &server.url);
    profile.image_input_models.clear();
    profile.models.retain(|model| model != "draw");
    crate::storage::write_json_atomic(
        &paths.providers.join("studio.json"),
        &serde_json::to_value(profile).unwrap(),
    )
    .unwrap();
    for deleted in [false, true] {
        if deleted {
            fs::remove_file(paths.providers.join("studio.json")).unwrap();
        }
        let failed = gui_response_fixture(handle, gui_image_input());
        assert_eq!(failed.status, 400);
        let error: Value = serde_json::from_slice(&read_upstream_payload(failed)).unwrap();
        assert_eq!(
            error["error"]["message"],
            "client.imageGeneration.inputUnavailable"
        );
        assert!(image_fixture_request(handle, "/codex-gui/v1/images/generations").is_err());
    }
    assert_eq!(server.calls(), 0);
    fs::remove_dir_all(root).unwrap();
}

fn pin_gui_official_input(
    handle: &tauri::AppHandle<tauri::test::MockRuntime>,
    id: &str,
    other: &str,
) {
    use crate::local_proxy::gui_images::*;
    use tauri::async_runtime::block_on;
    let select = |id: &str| ImageSelection::OfficialModel {
        id: id.to_owned(),
        model: "vision".into(),
    };
    assert!(block_on(codex_gui_image_input_models(
        handle.clone(),
        "../bad".into()
    ))
    .is_err());
    assert!(block_on(codex_gui_set_image_input_account(
        handle.clone(),
        select(id)
    ))
    .is_err());
    // The loopback upstream override is thread-local. Exercise the service on this worker.
    let models = official_inputs(handle.clone(), id.to_owned()).unwrap();
    assert_eq!(models, vec!["vision"]);
    assert!(block_on(codex_gui_set_image_input_account(
        handle.clone(),
        select(other)
    ))
    .is_err());
    assert!(block_on(codex_gui_set_image_account(handle.clone(), select(id))).is_err());
    block_on(codex_gui_set_image_input_account(
        handle.clone(),
        select(id),
    ))
    .unwrap();
}

#[test]
fn gui_image_official_input_uses_only_this_accounts_visible_image_models() {
    use crate::local_proxy::gui_images::*;
    use tauri::async_runtime::block_on;
    let app = breakdown_responsiveness_test_app();
    let handle = app.handle();
    assert!(handle.manage(crate::codex_gui::GuiState::default()));
    let paths = resolve_paths(handle).unwrap();
    let root = paths.state_file.parent().unwrap();
    let catalog = json!({"models":[
        {"slug":"text-only", "input_modalities":["text"]},
        {"slug":"vision", "input_modalities":["text","image"]},
        {"slug":"hidden", "visibility":"hide", "input_modalities":["text","image"]}
    ]});
    let server = AggregateTestServer::new(
        200,
        &catalog.to_string(),
        vec![("Content-Type", "application/json")],
    );
    let _upstream = AggregateOfficialUpstream::set(&server.url);
    let id = gui_image_account(&paths, "vision@example.test");
    let other = gui_image_account(&paths, "other@example.test");
    pin_gui_official_input(handle, &id, &other);
    read_upstream_payload(gui_response_fixture(handle, gui_image_input()));
    block_on(codex_gui_set_image_input_account(
        handle.clone(),
        ImageSelection::Account { id },
    ))
    .unwrap();
    read_upstream_payload(gui_response_fixture(handle, gui_image_input()));
    let requests = server.requests.lock().unwrap();
    assert_eq!(requests.len(), 3);
    assert!(requests[0].0.contains("/models?client_version="));
    assert_eq!(requests[1].1["model"], "vision");
    assert_eq!(requests[2].1["model"], "vision");
    assert!(server
        .auth_headers
        .lock()
        .unwrap()
        .iter()
        .all(|h| h["authorization"] == "Bearer test-token-vision@example.test"));
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn gui_image_saved_official_model_survives_restart_but_not_removal_from_its_catalog() {
    use crate::local_proxy::gui_images::*;
    let app = breakdown_responsiveness_test_app();
    let handle = app.handle();
    assert!(handle.manage(crate::codex_gui::GuiState::default()));
    let paths = resolve_paths(handle).unwrap();
    let root = paths.state_file.parent().unwrap();
    let server = AggregateTestServer::status(200);
    let _upstream = AggregateOfficialUpstream::set(&server.url);
    let id = gui_image_account(&paths, "vision@example.test");
    let state = handle.state::<crate::codex_gui::GuiState>();
    let cache = &state.proxy.image_input_models;
    cache
        .lock()
        .unwrap()
        .insert(id.clone(), vec!["vision".into()]);
    tauri::async_runtime::block_on(codex_gui_set_image_input_account(
        handle.clone(),
        ImageSelection::OfficialModel {
            id: id.clone(),
            model: "vision".into(),
        },
    ))
    .unwrap();

    cache.lock().unwrap().clear();
    read_upstream_payload(gui_response_fixture(handle, gui_image_input()));
    assert_eq!(server.requests.lock().unwrap()[0].1["model"], "vision");
    cache.lock().unwrap().insert(id, vec!["other".into()]);
    let failed = gui_response_fixture(handle, gui_image_input());
    assert_eq!(failed.status, 400);
    assert_eq!(server.calls(), 1);
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn gui_image_offline_input_changes_expire_the_cli_cache_without_replacing_its_models() {
    use crate::local_proxy::gui_images::*;
    let app = breakdown_responsiveness_test_app();
    let handle = app.handle();
    assert!(handle.manage(crate::codex_gui::GuiState::default()));
    let paths = resolve_paths(handle).unwrap();
    let server = AggregateTestServer::status(200);
    gui_image_provider(&paths, &server.url);
    let home = crate::codex_home::gui_home(handle).unwrap();
    fs::create_dir_all(&home).unwrap();
    let cache = home.join("models_cache.json");
    let models = json!([{"slug":"text","input_modalities":["text"]}]);
    for selection in [gui_provider_selection("read-images"), ImageSelection::Chat] {
        crate::storage::write_json_atomic(
            &cache,
            &json!({"fetched_at":"2026-12-18T10:00:00Z","models":models}),
        )
        .unwrap();
        tauri::async_runtime::block_on(codex_gui_set_image_input_account(
            handle.clone(),
            selection,
        ))
        .unwrap();
        let updated = read_json(&cache).unwrap();
        assert_eq!(updated["models"], models);
        assert_eq!(updated["fetched_at"], "2000-01-01T00:00:00Z");
    }
    assert_eq!(server.calls(), 0);
    fs::remove_dir_all(paths.state_file.parent().unwrap()).unwrap();
}

#[test]
fn gui_image_input_enables_cli_tools_on_text_only_providers_and_resets_independently() {
    use crate::local_proxy::gui_images::*;
    use tauri::async_runtime::block_on;
    let app = breakdown_responsiveness_test_app();
    let handle = app.handle();
    let paths = resolve_paths(handle).unwrap();
    let root = paths.state_file.parent().unwrap();
    let server = AggregateTestServer::status(200);
    gui_image_provider(&paths, &server.url);
    crate::storage::write_json_atomic(
        &root.join("codex-gui-account.json"),
        &json!({"kind":"provider","id":"studio"}),
    )
    .unwrap();
    let read = || {
        let payload = handle_proxy_request(
            handle,
            &Method::Get,
            "/codex-gui/v1/models",
            &[],
            vec![],
            None,
            None,
        )
        .unwrap();
        let catalog: Value = serde_json::from_slice(&read_upstream_payload(payload)).unwrap();
        catalog["models"][0]["input_modalities"].clone()
    };
    assert_eq!(read(), json!(["text"]));
    block_on(codex_gui_set_image_input_account(
        handle.clone(),
        gui_provider_selection("read-images"),
    ))
    .unwrap();
    assert_eq!(read(), json!(["text", "image"]));
    block_on(codex_gui_set_image_input_account(
        handle.clone(),
        ImageSelection::Chat,
    ))
    .unwrap();
    assert_eq!(read(), json!(["text"]));
    assert!(read_state(&paths).image_input_target.is_none());
    assert_eq!(server.calls(), 0);
    fs::remove_dir_all(root).unwrap();
}
