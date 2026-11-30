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
    let app = tauri::Builder::default()
        .any_thread()
        .manage(Arc::new(crate::gui_terminal::TerminalState::default()))
        .manage(Arc::new(crate::gui_terminal::links::LinkState::default()))
        .manage(Arc::new(csw_ssh_client::Client::default()))
        .setup(move |app| {
            start_server(
                app.handle().clone(),
                WebServerConfiguration {
                    port,
                    listen_on_all_interfaces: true,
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
