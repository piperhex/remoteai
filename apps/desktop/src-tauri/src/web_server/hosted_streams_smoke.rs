//! Opt-in, isolated HTTP/PTTY host. Never loads the installed client's settings or plugins.
use super::*;
use std::{
    path::PathBuf,
    time::{Duration, Instant},
};

#[test]
#[ignore = "isolated hosted terminal smoke server; requires explicit port and stop-file environment variables"]
fn serves_isolated_hosted_terminal() {
    let port: u16 = std::env::var("REMOTEAI_HOSTED_SMOKE_PORT")
        .expect("set REMOTEAI_HOSTED_SMOKE_PORT")
        .parse()
        .expect("valid test port");
    let stop = PathBuf::from(
        std::env::var("REMOTEAI_HOSTED_SMOKE_STOP")
            .expect("set REMOTEAI_HOSTED_SMOKE_STOP to an isolated sentinel path"),
    );
    assert!(
        !stop.exists(),
        "remove the previous test sentinel before starting"
    );
    let seconds = std::env::var("REMOTEAI_HOSTED_SMOKE_SECONDS")
        .ok()
        .and_then(|value| value.parse::<u64>().ok())
        .unwrap_or(300)
        .clamp(30, 900);
    let mut context = tauri::generate_context!();
    context.config_mut().identifier = "dev.codex.switch.hosted-terminal-smoke".into();
    for window in &mut context.config_mut().app.windows {
        window.create = false;
    }
    let desktop = std::env::var_os("REMOTEAI_SHARED_TERMINAL_UI").is_some();
    let frontend = "http://127.0.0.1:1507";
    context.config_mut().build.dev_url = Some(frontend.parse().unwrap());
    let mut arguments = context.config().app.windows[0]
        .additional_browser_args
        .clone()
        .unwrap_or_default();
    arguments.push_str(" --remote-debugging-port=9386");
    let app = tauri::Builder::default()
        .any_thread()
        .manage(crate::codex_gui::GuiState::default())
        .manage(crate::gui_terminal::workspace::Registry::default())
        .manage(Arc::new(crate::gui_terminal::TerminalState::default()))
        .manage(Arc::new(crate::gui_terminal::links::LinkState::default()))
        .manage(Arc::new(csw_ssh_client::Client::default()))
        .invoke_handler(tauri::generate_handler![
            crate::gui_terminal::workspace::agent_hub_terminal,
            crate::gui_terminal::workspace::agent_hub_peer_terminal,
        ])
        .setup(move |app| {
            let settings = if desktop {
                crate::models::AppSettings {
                    cloud_base_url: Some("https://fixture.invalid".into()),
                    cloud_user_id: Some("terminal-test".into()),
                    ..Default::default()
                }
            } else {
                Default::default()
            };
            crate::cloud::initialize_push_routing(app.handle(), &settings);
            if desktop {
                let route = crate::cloud::push_route(app.handle())?.unwrap();
                let device = crate::cloud::push_identity_for_route(app.handle(), &route)?.device_id;
                let url = format!("{frontend}/e2e/agenthub-terminal.html?device={device}");
                crate::webview_windows::builder(
                    app.handle(),
                    "main",
                    tauri::WebviewUrl::External(url.parse()?),
                )
                .additional_browser_args(&arguments)
                .title("AgentHub")
                .inner_size(1100.0, 680.0)
                .focused(false)
                .build()?;
            }
            start_server(
                app.handle().clone(),
                WebServerConfiguration {
                    port,
                    listen_on_all_interfaces: false,
                    lan_api_key: Some("hosted-terminal-smoke-test-key".into()),
                },
            )
            .map_err(std::io::Error::other)?;
            println!("HOSTED_TERMINAL_SMOKE_READY port={port}");
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                let deadline = Instant::now() + Duration::from_secs(seconds);
                while Instant::now() < deadline && !stop.exists() {
                    std::thread::sleep(Duration::from_millis(200));
                }
                stop_server();
                crate::gui_terminal::hosted::shutdown(&handle);
                handle.exit(0);
            });
            Ok(())
        })
        .build(context)
        .expect("build isolated hosted terminal test application");
    app.run(|_, event| {
        if matches!(event, tauri::RunEvent::Exit) {
            stop_server();
        }
    });
}
