use super::*;
use std::path::Path;
use toml_edit::DocumentMut;

fn flag(path: &Path, id: &str) -> bool {
    let document = fs::read_to_string(path)
        .unwrap()
        .parse::<DocumentMut>()
        .unwrap();
    document["model_providers"][id]["supports_websockets"]
        .as_bool()
        .unwrap()
}

#[test]
fn managed_files_survive_restart_repair_and_independent_toggles_without_touching_official() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let server = Server::http("127.0.0.1:0").unwrap();
    let fixture = GuiRuntimeFixture::new(&server);
    let app = fixture.app.handle();
    let paths = resolve_paths(app).unwrap();
    set_local_proxy_enabled(&paths, true).unwrap();
    let gui_id = crate::codex_gui::GUI_PROVIDER_ID;
    let local_id = crate::codex_config::LOCAL_PROXY_PROVIDER_ID;
    let gui = crate::codex_gui::prepare_test_home(app).join("config.toml");
    let local = &paths.current_config;
    fs::create_dir_all(&paths.codex_home).unwrap();
    fs::write(local, "notify = [\"keep-me\"]\n").unwrap();
    providers::apply_local_proxy_config_for_paths(&paths).unwrap();
    assert!(!flag(&gui, gui_id) && !flag(local, local_id));
    set(&fixture, Scope::Local, true);
    assert!(flag(local, local_id) && !flag(&gui, gui_id));
    set(&fixture, Scope::AgentHub, true);
    assert!(flag(local, local_id) && flag(&gui, gui_id));
    set(&fixture, Scope::Local, false);
    assert!(flag(&gui, gui_id) && !flag(local, local_id));
    assert!(fs::read_to_string(local).unwrap().contains("keep-me"));

    // A second app handle has no in-memory preference state. Recreate both providers.
    let restarted = gui_runtime_test_app();
    restarted.manage(crate::codex_gui::GuiState::default());
    fs::remove_file(&gui).unwrap();
    let next = crate::codex_gui::prepare_test_home(restarted.handle());
    assert!(flag(&next.join("config.toml"), gui_id));
    providers::apply_local_proxy_config_for_paths(&paths).unwrap();
    assert!(!flag(local, local_id));
    gui_runtime::shutdown(restarted.handle());

    let official =
        crate::codex_config::restore_official(&fs::read_to_string(local).unwrap(), None, None)
            .unwrap();
    fs::write(local, &official).unwrap();
    set_local_proxy_enabled(&paths, false).unwrap();
    set(&fixture, Scope::Local, true);
    set(&fixture, Scope::Local, false);
    assert_eq!(fs::read_to_string(local).unwrap(), official);
    assert!(flag(local, local_id));
}

#[test]
fn failed_write_leaves_the_last_confirmed_preference_and_provider_intact() {
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let server = Server::http("127.0.0.1:0").unwrap();
    let fixture = GuiRuntimeFixture::new(&server);
    let app = fixture.app.handle();
    let config = crate::codex_gui::prepare_test_home(app).join("config.toml");
    set(&fixture, Scope::AgentHub, true);
    fs::write(&config, "broken = [").unwrap();
    let change = set_proxy_websockets(app.clone(), Scope::AgentHub, false);
    assert!(tauri::async_runtime::block_on(change).is_err());
    assert!(crate::local_proxy::websocket_settings::gui_enabled(app).unwrap());
    assert_eq!(fs::read_to_string(&config).unwrap(), "broken = [");
}
