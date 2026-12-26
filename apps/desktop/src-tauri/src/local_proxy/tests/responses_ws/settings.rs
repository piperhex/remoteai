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
    assert!(flag(&gui, gui_id) && flag(local, local_id));
    set(&fixture, Scope::AgentHub, false);
    set(&fixture, Scope::Local, false);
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

    let custom =
        "[model_providers.codex-switch-local]\nname='Mine'\nbase_url='http://127.0.0.1:15722/v1'\n";
    fs::write(local, custom).unwrap();
    set(&fixture, Scope::Local, true);
    assert_eq!(fs::read_to_string(local).unwrap(), custom);
}

#[test]
fn agent_hub_idle_minutes_require_websockets_and_survive_restart_and_toggles() {
    use crate::local_proxy::websocket_settings::{
        agent_hub_websocket_idle_minutes, set_agent_hub_websocket_idle_minutes,
    };
    use tauri::async_runtime::block_on;
    if run_gui_runtime_test_in_subprocess() {
        return;
    }
    let server = Server::http("127.0.0.1:0").unwrap();
    let fixture = GuiRuntimeFixture::new(&server);
    let app = fixture.app.handle();
    let get = || block_on(agent_hub_websocket_idle_minutes(app.clone())).unwrap();
    let save = |n| block_on(set_agent_hub_websocket_idle_minutes(app.clone(), n));
    assert_eq!(get(), 5);
    for minutes in [1, 60, 12] {
        assert_eq!(save(minutes), Ok(minutes));
        assert_eq!(get(), minutes);
    }
    assert!(save(0).is_err() && save(61).is_err());
    set(&fixture, Scope::Local, false);
    assert_eq!(save(8), Ok(8));
    set(&fixture, Scope::AgentHub, false);
    assert!(save(6).is_err());
    let restarted = gui_runtime_test_app();
    let handle = restarted.handle().clone();
    assert!(!block_on(proxy_websockets(handle.clone(), Scope::AgentHub)).unwrap());
    assert_eq!(block_on(agent_hub_websocket_idle_minutes(handle)), Ok(8));
    set(&fixture, Scope::AgentHub, true);
    assert_eq!(get(), 8);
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
