fn gui_image_account(paths: &Paths, email: &str) -> String {
    let member = aggregate_official_account(paths, email);
    aggregate_api::member_account_id(&member)
        .unwrap()
        .to_owned()
}

fn image_fixture_request(
    app: &tauri::AppHandle<tauri::test::MockRuntime>,
    path: &str,
) -> Result<UpstreamPayload, String> {
    let body = json!({"model":"gpt-image-2","prompt":"sketch","images":[{"image_url":"data:image/png;base64,AA=="}]});
    handle_proxy_request(
        app,
        &Method::Post,
        path,
        &[("x-codex-image-turn-id".into(), "turn-images".into())],
        serde_json::to_vec(&body).unwrap(),
        None,
        None,
    )
}

#[test]
fn gui_image_invalid_file_can_be_repaired_without_falling_back_or_exposing_raw_data() {
    use crate::local_proxy::gui_images::*;
    let app = breakdown_responsiveness_test_app();
    let handle = app.handle();
    let paths = resolve_paths(handle).unwrap();
    let root = paths.state_file.parent().unwrap();
    fs::create_dir_all(root).unwrap();
    for invalid in [
        "broken",
        r#"{"kind":"account","id":""}"#,
        r#"{"kind":"account","id":"../other"}"#,
    ] {
        fs::write(root.join("codex-gui-image-account.json"), invalid).unwrap();
        let snapshot =
            tauri::async_runtime::block_on(codex_gui_image_settings(handle.clone())).unwrap();
        let wire = serde_json::to_value(snapshot).unwrap();
        assert!(wire["selection"].is_null());
        assert_eq!(wire["accounts"], json!([]));
        assert!(image_fixture_request(handle, "/codex-gui/v1/images/generations").is_err());
    }
    tauri::async_runtime::block_on(codex_gui_set_image_account(
        handle.clone(),
        ImageSelection::Chat,
    ))
    .unwrap();
    assert_eq!(
        read_json(&root.join("codex-gui-image-account.json")).unwrap(),
        json!({"kind":"chat"})
    );
    fs::remove_dir_all(root).unwrap();
}

fn pin_gui_image_account(handle: &tauri::AppHandle<tauri::test::MockRuntime>, id: &str) {
    use crate::local_proxy::gui_images::*;
    let settings =
        tauri::async_runtime::block_on(codex_gui_image_settings(handle.clone())).unwrap();
    let wire = serde_json::to_value(settings).unwrap();
    assert_eq!(wire["selection"]["kind"], "chat");
    assert_eq!(wire["accounts"].as_array().unwrap().len(), 3);
    assert!(wire["accounts"]
        .as_array()
        .unwrap()
        .iter()
        .all(|a| a.as_object().unwrap().len() == 3));
    let pinned = ImageSelection::Account { id: id.to_owned() };
    tauri::async_runtime::block_on(codex_gui_set_image_account(handle.clone(), pinned.clone()))
        .unwrap();
    let saved = tauri::async_runtime::block_on(codex_gui_image_settings(handle.clone())).unwrap();
    assert_eq!(
        serde_json::to_value(saved).unwrap()["selection"],
        serde_json::to_value(&pinned).unwrap()
    );
}

fn assert_gui_image_requests(
    handle: &tauri::AppHandle<tauri::test::MockRuntime>,
    official: &AggregateTestServer,
    id: &str,
) {
    for operation in ["generations", "edits"] {
        let response =
            image_fixture_request(handle, &format!("/codex-gui/v1/images/{operation}")).unwrap();
        assert_eq!(response.status, 200);
        let account = response.token_usage_account.as_ref().unwrap();
        assert_eq!(account.account_id, id);
        assert!(!account.auto_switch_eligible);
        read_upstream_payload(response);
    }
    for (url, body) in official.requests.lock().unwrap().iter() {
        assert!(matches!(
            url.as_str(),
            "/images/generations" | "/images/edits"
        ));
        assert_eq!(body["model"], "gpt-image-2");
        assert_eq!(body["images"][0]["image_url"], "data:image/png;base64,AA==");
    }
    assert_eq!(official.calls(), 2);
    assert!(official
        .auth_headers
        .lock()
        .unwrap()
        .iter()
        .all(|h| h["authorization"] == "Bearer test-token-art@example.test"));
}

fn assert_gui_chat_image_input(handle: &tauri::AppHandle<tauri::test::MockRuntime>, chat: &str) {
    let input = json!({"model":"gpt-5","input":[{"role":"user","content":[
        {"type":"input_image","image_url":"data:image/png;base64,AA=="}
    ]}]});
    let response = handle_proxy_request(
        handle,
        &Method::Post,
        "/codex-gui/v1/responses",
        &[],
        serde_json::to_vec(&input).unwrap(),
        None,
        None,
    )
    .unwrap();
    assert_eq!(
        response.token_usage_account.as_ref().unwrap().account_id,
        chat
    );
    read_upstream_payload(response);
}

#[test]
fn gui_image_pin_preserves_chat_external_proxy_and_original_model_for_both_endpoints() {
    use crate::local_proxy::gui_images::*;
    let app = breakdown_responsiveness_test_app();
    let handle = app.handle();
    let paths = resolve_paths(handle).unwrap();
    let root = paths.state_file.parent().unwrap();
    let official = AggregateTestServer::status(200);
    let _upstream = AggregateOfficialUpstream::set(&official.url);
    let id = gui_image_account(&paths, "art@example.test");
    let chat = gui_image_account(&paths, "chat@example.test");
    let other = gui_image_account(&paths, "external@example.test");
    let chat_config = json!({"kind":"account","id":chat});
    crate::storage::write_json_atomic(&root.join("codex-gui-account.json"), &chat_config).unwrap();
    let shared = ManagerStateFile {
        active_account_id: Some(other.clone()),
        image_generation_account_id: Some(other.clone()),
        ..Default::default()
    };
    write_state(&paths, &shared).unwrap();
    pin_gui_image_account(handle, &id);
    assert_gui_image_requests(handle, &official, &id);
    assert_eq!(
        read_json(&root.join("codex-gui-account.json")).unwrap(),
        chat_config
    );
    assert_eq!(
        read_state(&paths).image_generation_account_id.as_deref(),
        Some(other.as_str())
    );
    assert_gui_chat_image_input(handle, &chat);
    tauri::async_runtime::block_on(codex_gui_set_image_account(
        handle.clone(),
        ImageSelection::Chat,
    ))
    .unwrap();
    let response = image_fixture_request(handle, "/codex-gui/v1/images/generations").unwrap();
    assert_eq!(
        response.token_usage_account.as_ref().unwrap().account_id,
        chat
    );
    read_upstream_payload(response);
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn gui_image_pin_rejects_untrusted_and_deleted_accounts_without_replaying_on_chat() {
    use crate::local_proxy::gui_images::*;
    let app = breakdown_responsiveness_test_app();
    let handle = app.handle();
    let paths = resolve_paths(handle).unwrap();
    let root = paths.state_file.parent().unwrap();
    assert!(handle.manage(crate::codex_gui::GuiState::default()));
    let server = AggregateTestServer::status(429);
    let _upstream = AggregateOfficialUpstream::set(&server.url);
    let id = gui_image_account(&paths, "art@example.test");
    let selection = ImageSelection::Account { id: id.clone() };
    tauri::async_runtime::block_on(codex_gui_set_image_account(handle.clone(), selection)).unwrap();
    let chat_config = json!({"kind":"provider","id":"must-not-use-chat"});
    crate::storage::write_json_atomic(&root.join("codex-gui-account.json"), &chat_config).unwrap();
    for invalid in ["../escape", "", "000000000000000000000000"] {
        let bad = ImageSelection::Account { id: invalid.into() };
        let result =
            tauri::async_runtime::block_on(codex_gui_set_image_account(handle.clone(), bad));
        assert_eq!(result.unwrap_err(), "client.imageGeneration.unavailable");
    }
    let response = image_fixture_request(handle, "/codex-gui/v1/images/generations").unwrap();
    assert_eq!(response.status, 429);
    read_upstream_payload(response);
    let mut params = json!({"turnId":"turn-images",
        "item":{"id":"img", "type":"imageGeneration","status":"failed","failure":null}});
    super::gui_image_errors::annotate_event(handle, "item/completed", &mut params);
    assert_eq!(params["item"]["imageFailure"], "limit");
    let mut history = json!({"thread":{"turns":[{"id":"turn-images","items":[
        {"id":"img","type":"imageGeneration","status":"failed"}
    ]}]}});
    super::gui_image_errors::annotate_history(handle, &mut history);
    assert_eq!(
        history["thread"]["turns"][0]["items"][0]["imageFailure"],
        "limit"
    );
    fs::remove_file(managed_auth_path(&paths, &id)).unwrap();
    assert!(image_fixture_request(handle, "/codex-gui/v1/images/edits").is_err());
    assert_eq!(server.calls(), 1);
    assert_eq!(
        read_json(&root.join("codex-gui-account.json")).unwrap(),
        chat_config
    );
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn gui_image_cli_cache_recovers_original_inputs_when_returning_to_chat() {
    use crate::local_proxy::gui_images::*;
    use tauri::async_runtime::block_on;
    let app = breakdown_responsiveness_test_app();
    let handle = app.handle();
    assert!(handle.manage(crate::codex_gui::GuiState::default()));
    let paths = resolve_paths(handle).unwrap();
    let server = AggregateTestServer::status(200);
    gui_image_provider(&paths, &server.url);
    let home = crate::codex_home::gui_home(handle).unwrap();
    fs::create_dir_all(&home).unwrap();
    let cache = home.join("models_cache.json");
    let models = json!([
        {"slug":"text","input_modalities":["text"],"max_context_window":null},
        {"slug":"vision","input_modalities":["text","image"],"max_context_window":null},
        {"id":"unknown","max_context_window":null}
    ]);
    crate::storage::write_json_atomic(&cache, &json!({"models":models})).unwrap();
    let select = |choice| {
        block_on(codex_gui_set_image_input_account(handle.clone(), choice)).unwrap();
    };
    select(gui_provider_selection("read-images"));
    // Simulate two consecutive passive model/list requests and the CLI writing each
    // transformed response back to its local cache, retaining only the models and ETag.
    for _ in 0..2 {
        let raw = crate::codex_gui::cached_catalog(&home).unwrap();
        assert_eq!(raw["models"], models);
        let response = model_catalog(handle, json_payload(200, raw), |_| Ok(())).unwrap();
        let etag = header_value(&response.response_headers, "etag")
            .unwrap()
            .to_owned();
        let output: Value = serde_json::from_slice(&read_upstream_payload(response)).unwrap();
        for model in output["models"].as_array().unwrap() {
            assert_eq!(model["input_modalities"], json!(["text", "image"]));
        }
        let mut cli = json!({"models":output["models"],"etag":"unrelated"});
        restore_catalog(&home, &mut cli);
        assert_eq!(cli["models"], output["models"]);
        cli["etag"] = json!(etag);
        crate::storage::write_json_atomic(&cache, &cli).unwrap();
    }
    select(ImageSelection::Chat);
    assert_eq!(read_json(&cache).unwrap()["models"], models);
    assert_eq!(server.calls(), 0);
    fs::remove_dir_all(paths.state_file.parent().unwrap()).unwrap();
}
