//! Exercise the real external listener, production configuration writer and
//! retry boundary. All upstream credentials and thread data are synthetic.
use super::*;
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use toml_edit::DocumentMut;

mod cli;

const LOGIN: &str = "synthetic-login-bearer";
const ACTIVE: &str = "test-token-inference@example.test";

struct Fixture {
    gui: GuiRuntimeFixture,
    official: Server,
    provider: Server,
    paths: Paths,
    base: String,
    state: ManagerStateFile,
}

fn login(paths: &Paths) -> String {
    let claims = json!({
        "email":"login@example.test", "sub":"login-user", "exp":2100000000,
        "https://api.openai.com/auth":{
            "chatgpt_account_id":"login-workspace", "chatgpt_plan_type":"plus"
        }
    });
    let auth = json!({
        "auth_mode":"chatgpt", "OPENAI_API_KEY":null,
        "tokens":{
            "id_token":format!("e30.{}.fixture", URL_SAFE_NO_PAD.encode(claims.to_string())),
            "access_token":LOGIN, "refresh_token":"fixture", "account_id":"login-workspace"
        },
        "last_refresh": chrono::Utc::now().to_rfc3339()
    });
    let (_, _, _, id) = account_fields(&auth).unwrap();
    crate::storage::write_json_atomic(&managed_auth_path(paths, &id), &auth).unwrap();
    id
}

impl Fixture {
    fn new() -> Self {
        let official = Server::http("127.0.0.1:0").unwrap();
        let provider = Server::http("127.0.0.1:0").unwrap();
        let gui = GuiRuntimeFixture::new(&provider);
        let paths = resolve_paths(gui.app.handle()).unwrap();
        let base = routing::mock_official(&gui, &official, RequestOrigin::External).install();
        let state = ManagerStateFile {
            active_account_id: Some(gui_image_account(&paths, "inference@example.test")),
            local_proxy_openai_auth_account_id: Some(login(&paths)),
            local_proxy_enabled: true,
            ..Default::default()
        };
        Self {
            gui,
            official,
            provider,
            paths,
            base,
            state,
        }
    }

    fn apply(&self, state: &ManagerStateFile) -> DocumentMut {
        write_state(&self.paths, state).unwrap();
        providers::apply_local_proxy_config_for_paths(&self.paths).unwrap();
        self.config()
    }

    fn config(&self) -> DocumentMut {
        fs::read_to_string(&self.paths.current_config)
            .unwrap()
            .parse()
            .unwrap()
    }

    fn native(&self) -> String {
        let url = self.base.replace("/v1", "/codex-switch-official/v1");
        let config = self.apply(&self.state);
        assert_eq!(config["model_provider"].as_str(), Some("openai"));
        assert_eq!(config["openai_base_url"].as_str(), Some(url.as_str()));
        assert_eq!(
            config["model_providers"]["codex-switch-local"]["base_url"].as_str(),
            Some(self.base.as_str())
        );
        assert!(!config.to_string().contains(LOGIN));
        url
    }

    fn switch_provider(&self) {
        let mut third_party = self.state.clone();
        third_party.active_account_id = None;
        third_party.active_provider_id = Some("gui-runtime".into());
        let config = self.apply(&third_party);
        assert_eq!(
            config["model_provider"].as_str(),
            Some("codex-switch-local")
        );
        assert!(config.get("openai_base_url").is_none());
    }

    fn assert_idle(&self) {
        for server in [&self.official, &self.provider] {
            assert!(server
                .recv_timeout(Duration::from_millis(100))
                .unwrap()
                .is_none());
        }
    }
}

#[test]
fn native_catalog_uses_the_inference_identity_and_preserves_the_client_version() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let f = Fixture::new();
    let url = f.native();
    let pending = gui_runtime_client()
        .get(format!("{url}/models?client_version=0.180.0"))
        .bearer_auth(LOGIN)
        .header("ChatGPT-Account-Id", "login-workspace");
    let worker = thread::spawn(move || pending.send().unwrap().status());
    let request = receive(&f.official);
    assert_eq!(request.url(), "/models?client_version=0.180.0");
    assert_eq!(
        header(&request, "authorization"),
        Some(format!("Bearer {ACTIVE}").as_str())
    );
    assert_eq!(
        header(&request, "chatgpt-account-id"),
        Some("test-workspace")
    );
    let catalog = json!({"models":[{"slug": MODEL}]}).to_string();
    let json = Header::from_bytes("Content-Type", "application/json").unwrap();
    request
        .respond(Response::from_string(catalog).with_header(json))
        .unwrap();
    assert_eq!(worker.join().unwrap(), 200);
    f.assert_idle();
}

#[test]
fn official_login_authenticates_http_and_keeps_polling_live() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let f = Fixture::new();
    let url = f.native();
    let client = gui_runtime_client();
    let post = || {
        client
            .post(format!("{url}/responses"))
            .json(&json!({"model":MODEL,"input":"hello"}))
    };
    for request in [
        post(),
        post().bearer_auth("wrong"),
        post().bearer_auth(GUI_TOKEN),
        post().bearer_auth(LOGIN).header("x-api-key", "other"),
    ] {
        assert_eq!(request.send().unwrap().status(), 401);
    }
    let pending = post()
        .bearer_auth(LOGIN)
        .header("thread-id", "native-active")
        .header("ChatGPT-Account-Id", "login-workspace")
        .header("Cookie", "secret=login")
        .header("x-openai-actor-authorization", "login-actor");
    let worker = thread::spawn(move || pending.send().unwrap().status());
    let request = receive(&f.official);
    assert_eq!(request.url(), "/responses");
    assert_eq!(
        header(&request, "authorization"),
        Some(format!("Bearer {ACTIVE}").as_str())
    );
    assert_eq!(
        header(&request, "chatgpt-account-id"),
        Some("test-workspace")
    );
    assert!(header(&request, "cookie").is_none());
    assert!(header(&request, "x-openai-actor-authorization").is_none());
    let start = Instant::now();
    for _ in 0..3 {
        let app = f.gui.app.handle().clone();
        let status = tauri::async_runtime::block_on(get_local_proxy_status(app.clone())).unwrap();
        assert_eq!(status.base_url, f.base);
        let sessions = tauri::async_runtime::block_on(list_proxy_sessions(app)).unwrap();
        assert!(sessions
            .iter()
            .any(|s| s.id == "native-active" && s.active_requests == 1));
    }
    assert!(start.elapsed() < Duration::from_secs(5));
    runtime_upstream_reply(request, "default");
    assert_eq!(worker.join().unwrap(), 200);
    let rows = list_proxy_session_requests_blocking("native-active").unwrap();
    let details = session_http::load("native-active", rows[0].id).unwrap();
    let saved = serde_json::to_string(&details).unwrap();
    assert!(!saved.contains(LOGIN));
    assert!(!saved.contains("secret=login"));
    assert!(!saved.contains("login-workspace"));
    f.assert_idle();
}

#[test]
fn native_socket_is_revoked_on_switch_and_mixed_routes_reject_login() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let f = Fixture::new();
    let url = f.native();
    assert_eq!(connect(&url, "wrong").unwrap_err(), 401);
    let mut socket = connect(&url, LOGIN).unwrap();
    send(&mut socket, create(None, follow_up()));
    let mut upstream = accept(&f.official, ACTIVE);
    read(&mut upstream);
    finish(&mut upstream, &mut socket, 1);
    f.switch_provider();
    send(&mut socket, create(Some("resp_1"), follow_up()));
    assert_eq!(read(&mut socket)["status"], 403);
    assert_eq!(connect(&url, LOGIN).unwrap_err(), 403);
    let image = ImageModelTarget::Provider {
        provider_id: "gui-runtime".into(),
        model: MODEL.into(),
    };
    for patch in 0..5 {
        let mut mixed = f.state.clone();
        match patch {
            0 => mixed.image_input_target = Some(image.clone()),
            1 => mixed.image_output_target = Some(image.clone()),
            2 => mixed.auto_switch_provider_id = Some("gui-runtime".into()),
            3 => mixed.active_provider_group = Some("group".into()),
            _ => mixed.active_provider_id = Some("aggregate:fixture".into()),
        }
        write_state(&f.paths, &mixed).unwrap();
        assert_eq!(connect(&url, LOGIN).unwrap_err(), 403);
        assert_eq!(
            gui_runtime_client()
                .get(format!("{url}/models"))
                .bearer_auth(LOGIN)
                .send()
                .unwrap()
                .status(),
            403
        );
    }
    f.assert_idle();
}

#[test]
fn live_fallback_and_image_settings_update_the_builtin_route_together() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let f = Fixture::new();
    let url = f.native();
    let app = f.gui.app.handle();
    let provider = providers::read_provider(&f.paths, "gui-runtime").unwrap();
    let fallback = |enabled| {
        tauri::async_runtime::block_on(providers::set_provider_auto_switch_enabled(
            app.clone(),
            provider.id.clone(),
            enabled,
        ))
        .unwrap();
    };
    let image = |target| {
        tauri::async_runtime::block_on(set_image_model_target(
            app.clone(),
            ImageRouteKind::Output,
            target,
        ))
        .unwrap();
    };
    let is_native = || crate::codex_config::uses_official_proxy(&f.config().to_string());
    fallback(true);
    assert!(!is_native());
    assert_eq!(connect(&url, LOGIN).unwrap_err(), 403);
    image(Some(ImageModelTarget::Provider {
        provider_id: provider.id.clone(),
        model: provider.models[0].clone(),
    }));
    fallback(false);
    assert!(!is_native());
    assert_eq!(connect(&url, LOGIN).unwrap_err(), 403);
    image(None);
    assert!(is_native());
    assert!(connect(&url, LOGIN).is_ok());
    f.assert_idle();
}

#[test]
fn failed_fallback_switch_restores_the_login_route_and_original_settings() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let f = Fixture::new();
    let original = "model='saved-model'\nopenai_base_url='https://example.test/v1'\n";
    crate::storage::write_text_atomic(&f.paths.current_config, original).unwrap();
    let url = f.native();
    let previous = f.config().to_string();
    fs::write(f.paths.codex_home.join("state_5.sqlite"), b"broken").unwrap();
    let change = providers::set_provider_auto_switch_enabled(
        f.gui.app.handle().clone(),
        "gui-runtime".into(),
        true,
    );
    assert!(tauri::async_runtime::block_on(change).is_err());
    assert!(try_read_state(&f.paths)
        .unwrap()
        .auto_switch_provider_id
        .is_none());
    assert_eq!(f.config().to_string(), previous);
    assert_eq!(
        fs::read_to_string(&f.paths.config_backup).unwrap(),
        original
    );
    assert!(connect(&url, LOGIN).is_ok());
    f.assert_idle();
}

#[test]
fn losing_the_inference_account_and_reselecting_through_concurrent_routing() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let f = Fixture::new();
    let url = f.native();
    let mut inactive = f.state.clone();
    inactive.active_account_id = None;
    let config = f.apply(&inactive);
    assert_eq!(
        config["model_provider"].as_str(),
        Some("codex-switch-local")
    );
    assert!(config.get("openai_base_url").is_none());
    assert_eq!(connect(&url, LOGIN).unwrap_err(), 403);
    tauri::async_runtime::block_on(set_concurrent_account_routing_enabled(
        f.gui.app.handle().clone(),
        true,
        None,
    ))
    .unwrap();
    assert_eq!(f.config()["openai_base_url"].as_str(), Some(url.as_str()));
    assert!(connect(&url, LOGIN).is_ok());
    assert_eq!(
        read_json(&f.paths.current_auth).unwrap()["tokens"]["access_token"],
        LOGIN
    );
    f.assert_idle();
}

#[test]
fn rebind_and_stop_keep_the_original_backup_and_gui_route() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let mut f = Fixture::new();
    let old =
        "model = 'saved-model'\nopenai_base_url = 'https://user.example/v1'\nnotify = ['notice']\n";
    crate::storage::write_text_atomic(&f.paths.current_config, old).unwrap();
    let first = f.native();
    let gui = crate::codex_gui::prepare_test_home(f.gui.app.handle()).join("config.toml");
    let original_gui = fs::read_to_string(&gui).unwrap();
    assert!(!original_gui.contains("openai_base_url"));
    let replacement = routing::mock_official(&f.gui, &f.official, RequestOrigin::External);
    stop_server();
    f.base = replacement.install();
    providers::restore_local_proxy_config_for_state(f.gui.app.handle()).unwrap();
    let next = f.config();
    assert!(!next.to_string().contains(&first));
    assert_eq!(next["openai_base_url"].as_str(), Some(f.native().as_str()));
    let mut third_party = f.state.clone();
    third_party.auto_switch_provider_id = Some("gui-runtime".into());
    let fallback = f.apply(&third_party);
    assert_eq!(
        fallback["model_provider"].as_str(),
        Some("codex-switch-local")
    );
    assert_eq!(
        fallback["openai_base_url"].as_str(),
        Some("https://user.example/v1")
    );
    assert_eq!(fs::read_to_string(&f.paths.config_backup).unwrap(), old);
    f.native();
    stop_server();
    commit_stopped_proxy_configuration(
        f.gui.app.handle(),
        &f.paths,
        true,
        f.state.active_account_id.as_deref(),
    )
    .unwrap();
    assert!(!f.paths.config_backup.exists());
    let restored = f.config();
    assert_eq!(restored["model"].as_str(), Some("saved-model"));
    assert_eq!(
        restored["openai_base_url"].as_str(),
        Some("https://user.example/v1")
    );
    assert!(!crate::codex_config::contains_local_proxy(
        &restored.to_string()
    ));
    assert_eq!(fs::read_to_string(gui).unwrap(), original_gui);
    f.assert_idle();
}

#[test]
fn login_rotation_and_loopback_restrictions_do_not_change_the_inference_account() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let f = Fixture::new();
    let url = f.native();
    let mut headers = vec![("authorization".into(), format!("Bearer {LOGIN}"))];
    let login = official_login::Login::extract("/codex-switch-official/v1/responses", &mut headers)
        .unwrap();
    let denied = login.authorize(f.gui.app.handle(), false).err().unwrap();
    assert_eq!(denied.status, 403);
    let mut live = read_json(&f.paths.current_auth).unwrap();
    live["tokens"]["access_token"] = json!("refreshed-login");
    live["last_refresh"] = json!((chrono::Utc::now() + chrono::Duration::minutes(1)).to_rfc3339());
    crate::storage::write_json_atomic(&f.paths.current_auth, &live).unwrap();
    let mut socket = connect(&url, "refreshed-login").unwrap();
    send(&mut socket, create(None, follow_up()));
    let mut upstream = accept(&f.official, ACTIVE);
    read(&mut upstream);
    finish(&mut upstream, &mut socket, 1);
    assert_eq!(connect(&url, LOGIN).unwrap_err(), 401);
    let mut changed = f.state.clone();
    changed.local_proxy_openai_auth_account_id = changed.active_account_id.clone();
    f.apply(&changed);
    assert_eq!(connect(&url, "refreshed-login").unwrap_err(), 401);
    assert!(connect(&url, ACTIVE).is_ok());
    changed.local_proxy_openai_auth_account_id = None;
    let unsigned = f.apply(&changed);
    assert_eq!(
        unsigned["model_provider"].as_str(),
        Some("codex-switch-local")
    );
    assert!(unsigned.get("openai_base_url").is_none());
    assert_eq!(connect(&url, ACTIVE).unwrap_err(), 403);
    f.assert_idle();
}

#[test]
fn authorization_cannot_outlive_the_route_at_forward_or_quota_retry() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let f = Fixture::new();
    f.native();
    let path = "/codex-switch-official/v1/responses";
    let mut headers = vec![("authorization".into(), format!("Bearer {LOGIN}"))];
    let login = official_login::Login::extract(path, &mut headers).unwrap();
    assert!(headers.is_empty());
    let app = f.gui.app.handle();
    assert!(login.authorize(app, true).is_ok());
    f.switch_provider();
    for (method, url) in [
        (Method::Get, "/codex-switch-official/v1/models"),
        (Method::Post, path),
    ] {
        let body = json!({"model":MODEL, "input":"race"})
            .to_string()
            .into_bytes();
        let rejected = handle_proxy_request(app, &method, url, &headers, body, None, None).unwrap();
        assert_eq!(rejected.status, 403);
    }
    // The regular, non-native provider path still works and strips client credentials.
    let pending = gui_runtime_client()
        .post(format!("{}/responses", f.base))
        .bearer_auth(LOGIN)
        .header("ChatGPT-Account-Id", "login-workspace")
        .header("Cookie", "secret=login")
        .header("x-openai-actor-authorization", "login-actor")
        .header("x-openai-fedramp", "login-region")
        .header(official_affinity::TURN_STATE, "private-state")
        .json(&json!({"model":MODEL,"input":"ordinary"}));
    let worker = thread::spawn(move || pending.send().unwrap().status());
    let request = receive(&f.provider);
    assert_eq!(
        header(&request, "authorization"),
        Some("Bearer sk-upstream")
    );
    for key in [
        "chatgpt-account-id",
        "cookie",
        "x-openai-actor-authorization",
        "x-openai-fedramp",
        official_affinity::TURN_STATE,
    ] {
        assert!(header(&request, key).is_none());
    }
    runtime_upstream_reply(request, "default");
    assert_eq!(worker.join().unwrap(), 200);
    f.assert_idle();
}
