use super::*;
use crate::local_proxy::{official_image_settings as settings, websocket_settings::Scope};
use tauri::async_runtime::block_on;

const FILES: &str = "/backend-api/files";
const RESPONSES: &str = "/backend-api/codex/responses";
const GUI: &str = "/codex-gui/v1/responses";
const EXTERNAL: &str = "/v1/responses";

fn answer(index: usize, call: &Call) -> Reply {
    match call.path.as_str() {
        FILES => {
            let host = call.header("host").unwrap();
            reply(
                200,
                json!({"file_id":format!("file-{index}"),
                "upload_url":format!("http://{host}/blob?signature=private"),
                "upload_headers":{"x-ms-version":"2021-08-06"}}),
            )
        }
        "/blob?signature=private" => reply(201, json!({})),
        path if path.ends_with("/uploaded") => reply(200, json!({"status":"success"})),
        RESPONSES => completed(),
        _ => panic!("unexpected path {}", call.path),
    }
}

fn configure(fixture: &GuiRuntimeFixture) {
    let app = fixture.app.handle();
    let paths = resolve_paths(app).unwrap();
    let account = gui_image_account(&paths, "images@example.test");
    let mut state = enabled_concurrent_priority_state();
    state.active_account_id = Some(account.clone());
    write_state(&paths, &state).unwrap();
    crate::storage::write_json_atomic(
        &app.path()
            .app_data_dir()
            .unwrap()
            .join("codex-gui-account.json"),
        &json!({"kind":"account","id":account,"revision":1}),
    )
    .unwrap();
}

fn proxy(fixture: &GuiRuntimeFixture, path: &str, input: &Value) {
    let app = fixture.app.handle();
    let result = handle_proxy_request(
        app,
        &Method::Post,
        path,
        &lite_test_headers(),
        serde_json::to_vec(input).unwrap(),
        Some("image-reuse"),
        None,
    )
    .unwrap();
    assert_eq!(result.status, 200);
    read_upstream_payload(result);
}

#[test]
fn both_http_routes_default_on_and_apply_independent_switches_to_cached_images() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let server = Mock::new(answer);
    let fixture = GuiRuntimeFixture::new(&server.server);
    configure(&fixture);
    let _mock = AggregateOfficialUpstream::set(&format!("{}/backend-api/codex", server.url()));
    let app = fixture.app.handle();
    let enabled = |scope| block_on(settings::proxy_image_reuse(app.clone(), scope)).unwrap();
    let change = |scope, value| {
        assert_eq!(
            block_on(settings::set_proxy_image_reuse(app.clone(), scope, value)),
            Ok(value)
        )
    };
    assert!(enabled(Scope::Local) && enabled(Scope::AgentHub));
    let mut value = request();
    proxy(&fixture, GUI, &value);
    value["input"]
        .as_array_mut()
        .unwrap()
        .push(json!({"type":"function_call_output","output":[image(PNG)]}));
    proxy(&fixture, GUI, &value);
    change(Scope::AgentHub, false);
    proxy(&fixture, GUI, &value);
    proxy(&fixture, EXTERNAL, &value);
    assert!(!enabled(Scope::AgentHub) && enabled(Scope::Local));
    change(Scope::Local, false);
    change(Scope::AgentHub, true);
    proxy(&fixture, EXTERNAL, &value);
    proxy(&fixture, GUI, &value);
    assert_persisted_preferences();
    assert_switched_images(&server.calls());
    fs::write(
        app.path()
            .app_data_dir()
            .unwrap()
            .join("agent-hub-image-reuse.json"),
        b"invalid",
    )
    .unwrap();
    assert!(block_on(settings::proxy_image_reuse(app.clone(), Scope::AgentHub)).is_err());
    proxy(&fixture, GUI, &value);
    assert_eq!(first_image(&server.calls()[9]), image(PNG));
    runtime::cleanup_cache(&fixture);
}

fn assert_persisted_preferences() {
    let restart = gui_runtime_test_app();
    let read =
        |scope| block_on(settings::proxy_image_reuse(restart.handle().clone(), scope)).unwrap();
    assert!(!read(Scope::Local));
    assert!(read(Scope::AgentHub));
}

fn assert_switched_images(calls: &[Call]) {
    assert_eq!(calls.len(), 9);
    assert_upload(calls);
    for i in [3, 4, 6, 8] {
        assert_eq!(calls[i].path, RESPONSES);
        assert_eq!(
            first_image(&calls[i]),
            json!({"type":"input_image","file_id":"file-0","detail":"high"})
        );
        assert_eq!(calls[i].json()["reasoning"]["context"], "all_turns");
        assert!(!String::from_utf8_lossy(&calls[i].body).contains("base64"));
    }
    assert_eq!(
        calls[4].json()["input"][1]["output"][0]["file_id"],
        "file-0"
    );
    for i in [5, 7] {
        assert_eq!(first_image(&calls[i]), image(PNG));
    }
}

fn assert_upload(calls: &[Call]) {
    use base64::{engine::general_purpose::STANDARD, Engine as _};
    assert_eq!(calls[0].path, FILES);
    assert_eq!(
        calls[0].json(),
        json!({"use_case":"codex","file_name":"image.png","file_size":calls[1].body.len()})
    );
    assert_eq!(calls[2].path, "/backend-api/files/file-0/uploaded");
    for i in [0, 2, 3] {
        assert_eq!(calls[i].method, Method::Post);
        assert_eq!(
            calls[i].header("authorization"),
            Some("Bearer test-token-images@example.test")
        );
        assert_eq!(
            calls[i].header("chatgpt-account-id"),
            Some("test-workspace")
        );
    }
    for i in [0, 2] {
        let version = calls[i].header("version").unwrap();
        assert!(semver::Version::parse(version).is_ok());
        assert_eq!(
            calls[i].header("user-agent").unwrap(),
            format!("codex_cli_rs/{version}")
        );
        assert_eq!(calls[i].header("originator"), Some("codex_cli_rs"));
    }
    assert_eq!(calls[1].method, Method::Put);
    assert_eq!(calls[1].body, STANDARD.decode(PNG).unwrap());
    assert_eq!(calls[1].header("x-ms-blob-type"), Some("BlockBlob"));
    assert_eq!(calls[1].header("x-ms-version"), Some("2021-08-06"));
    assert_eq!(calls[1].header("content-type"), Some("image/png"));
    for name in [
        "authorization",
        "chatgpt-account-id",
        "cookie",
        "x-openai-internal-codex-responses-lite",
    ] {
        assert!(calls[1].header(name).is_none());
    }
}

fn direct(server: &Mock, credentials: &OfficialProxyCredentials, input: Value) -> u16 {
    let app = breakdown_responsiveness_test_app();
    let _scope = settings::RequestScope::enter(app.handle(), EXTERNAL);
    let body = zstd::stream::encode_all(input.to_string().as_bytes(), 0).unwrap();
    let endpoint = format!("{}/backend-api/codex/responses", server.url());
    let upstream = OfficialHttpRequest {
        method: &Method::Post,
        url: &endpoint,
        headers: &[("content-encoding".into(), "zstd".into())],
        body: &body,
    };
    let result =
        send_official_request(app.handle(), &Client::new(), &upstream, credentials).unwrap();
    let status = result.status;
    read_upstream_payload(result);
    status
}

#[test]
fn token_refresh_reuses_a_file_but_account_or_workspace_changes_cannot() {
    let server = Mock::new(answer);
    let mut credentials = lite_credentials();
    assert_eq!(direct(&server, &credentials, request()), 200);
    credentials.authentication = OfficialRequestAuthentication::OAuth {
        access_token: "refreshed".into(),
        chatgpt_account_id: None,
    };
    assert_eq!(direct(&server, &credentials, request()), 200);
    credentials.token_usage_account.account_id = "another".into();
    assert_eq!(direct(&server, &credentials, request()), 200);
    credentials.authentication = OfficialRequestAuthentication::OAuth {
        access_token: "refreshed".into(),
        chatgpt_account_id: Some("workspace".into()),
    };
    assert_eq!(direct(&server, &credentials, request()), 200);
    let ids: Vec<_> = server
        .calls()
        .iter()
        .filter(|c| c.path == RESPONSES)
        .map(|c| first_image(c)["file_id"].clone())
        .collect();
    assert_eq!(
        ids,
        json!(["file-0", "file-0", "file-5", "file-9"])
            .as_array()
            .unwrap()
            .clone()
    );
}

#[test]
fn stale_file_is_refreshed_once_and_a_fresh_rejection_falls_back_to_inline() {
    let server = Mock::new(|i, c| {
        if i == 4 || i == 9 {
            let id = first_image(c)["file_id"].as_str().unwrap().to_owned();
            return reply(
                404,
                json!({"error":{"message":format!("Files [{id}] were not found"),"code":null}}),
            );
        }
        answer(i, c)
    });
    let account = lite_credentials();
    for _ in 0..3 {
        assert_eq!(direct(&server, &account, request()), 200);
    }
    assert_eq!(first_image(&server.calls()[8])["file_id"], "file-5");
    assert_eq!(server.paths().iter().filter(|p| *p == FILES).count(), 3);
    let fresh = Mock::new(|i, c| {
        if i == 3 {
            reply(400, json!({"error":{"code":"unsupported_file_id"}}))
        } else {
            answer(i, c)
        }
    });
    for _ in 0..2 {
        assert_eq!(direct(&fresh, &account, request()), 200);
    }
    assert_eq!(fresh.calls().len(), 6);
    for i in [4, 5] {
        assert_eq!(first_image(&fresh.calls()[i]), image(PNG));
    }
}

#[test]
fn untrusted_storage_or_upload_failure_uses_inline_and_accepted_responses_never_replay() {
    let server = Mock::new(|i, c| {
        if i == 0 {
            reply(
                200,
                json!({"file_id":"file-bad","upload_url":"https://unrelated.invalid/image"}),
            )
        } else {
            answer(i, c)
        }
    });
    let account = lite_credentials();
    for _ in 0..2 {
        assert_eq!(direct(&server, &account, request()), 200);
    }
    assert_eq!(server.paths(), [FILES, RESPONSES, RESPONSES]);
    assert_eq!(first_image(&server.calls()[1]), image(PNG));
    let accepted = Mock::new(|i, c| {
        if i == 3 {
            reply(
                400,
                json!({"error":{"code":"file_expired"},"usage":{"input_tokens":33}}),
            )
        } else {
            answer(i, c)
        }
    });
    assert_eq!(direct(&accepted, &account, request()), 400);
    assert_eq!(accepted.calls().len(), 4);
}

#[test]
fn retry_only_repeats_confirmation_and_storage_uses_signed_headers() {
    let server = Mock::new(|i, c| match i {
        0 => reply(
            200,
            json!({"file_id":"file-retry",
                "upload_url":format!("http://{}/blob?signature=private", c.header("host").unwrap()),
                "upload_headers":{"Content-Type":"application/octet-stream"}}),
        ),
        2 => reply(200, json!({"status":"retry"})),
        _ => answer(i, c),
    });
    assert_eq!(direct(&server, &lite_credentials(), request()), 200);
    let calls = server.calls();
    assert_eq!(calls.len(), 5);
    assert_eq!(
        calls[1].header("content-type"),
        Some("application/octet-stream")
    );
    assert_eq!(calls[2].path, "/backend-api/files/file-retry/uploaded");
    assert_eq!(calls[3].path, calls[2].path);
    assert_eq!(first_image(&calls[4])["file_id"], "file-retry");
}
