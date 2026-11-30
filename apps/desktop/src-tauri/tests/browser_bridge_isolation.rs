//! Real WebView2 regression: browser documents must not inherit the application IPC bridge.
#![cfg(windows)]

#[path = "../src/windows_test_resources.rs"]
mod windows_test_resources;

use serde_json::{json, Value};
use std::{sync::mpsc, time::Duration};
use tauri::{Manager, WebviewUrl};
use tiny_http::{Header, Response, Server, StatusCode};

const PROBE: &str = r#"<!doctype html><meta charset="utf-8"><title>Browser isolation</title>
<script>
const stage = new URL(location.href).searchParams.get('stage');
const result = {
  stage, bridge: '__TAURI_INTERNALS__' in window, native: 'isTauri' in window,
  globalApi: '__TAURI__' in window, plugin: '__bridgeTestPlugin' in window,
  browserScript: window.__browserTestScript === true,
};
fetch('/report', {method:'POST',body:JSON.stringify(result)}).then(() => {
  if (stage === 'redirect') location.replace('/probe?stage=navigation');
  if (stage === 'navigation') {
    sessionStorage.setItem('bridge-reload', '1'); location.reload();
  }
});
</script>"#;

fn fixture(server: Server, send: mpsc::Sender<Value>) {
    for mut request in server.incoming_requests() {
        if request.url() == "/redirect" {
            request
                .respond(
                    Response::empty(StatusCode(302)).with_header(
                        Header::from_bytes("Location", "/probe?stage=redirect").unwrap(),
                    ),
                )
                .unwrap();
        } else if request.url() == "/report" {
            let value: Value = serde_json::from_reader(request.as_reader()).unwrap();
            request.respond(Response::from_string("ok")).unwrap();
            if send.send(value).is_err() {
                break;
            }
        } else {
            let html = PROBE.replace(
                "const stage =",
                "const stage = location.search === '?stage=navigation' && sessionStorage.getItem('bridge-reload') ? 'reload' :",
            );
            request
                .respond(Response::from_string(html).with_header(
                    Header::from_bytes("Content-Type", "text/html; charset=utf-8").unwrap(),
                ))
                .unwrap();
        }
    }
}

#[test]
fn browser_documents_have_no_bridge_across_redirect_navigation_and_reload() {
    let server = Server::http("127.0.0.1:0").unwrap();
    let base = format!("http://{}", server.server_addr());
    let (send, receive) = mpsc::channel();
    std::thread::spawn(move || fixture(server, send));
    let profile = tempfile::tempdir().unwrap();
    let mut context = tauri::test::mock_context(tauri::test::noop_assets());
    context.config_mut().identifier = "dev.codex.switch.bridge-isolation-test".into();
    context.config_mut().build.dev_url = Some(base.parse().unwrap());
    let plugin = tauri::plugin::Builder::<tauri::Wry>::new("bridge-test")
        .js_init_script("window.__bridgeTestPlugin = true;")
        .build();
    let (result_send, result_receive) = mpsc::channel();
    let app = tauri::Builder::default()
        .any_thread()
        .plugin(plugin)
        .setup(move |app| {
            tauri::WebviewWindowBuilder::new(
                app,
                "main",
                WebviewUrl::External(format!("{base}/probe?stage=native").parse()?),
            )
            .data_directory(profile.path().join("native"))
            .visible(false)
            .build()?;
            let browser = tauri::webview::WebviewBuilder::new(
                "browser",
                WebviewUrl::External(format!("{base}/redirect").parse()?),
            )
            .disable_tauri_bridge()
            .initialization_script("window.__browserTestScript = true;")
            .data_directory(profile.path().join("browser"));
            app.get_window("main").unwrap().add_child(
                browser,
                tauri::LogicalPosition::new(0.0, 0.0),
                tauri::LogicalSize::new(640.0, 480.0),
            )?;
            tauri::WebviewWindowBuilder::new(
                app,
                "browser-popup",
                WebviewUrl::External(format!("{base}/probe?stage=popup").parse()?),
            )
            .disable_tauri_bridge()
            .initialization_script("window.__browserTestScript = true;")
            .data_directory(profile.path().join("popup"))
            .visible(false)
            .build()?;
            let handle = app.handle().clone();
            let controlled_url: url::Url = format!("{base}/probe?stage=host-navigation")
                .parse()
                .unwrap();
            std::thread::spawn(move || {
                let _profile = profile;
                let mut results = Vec::new();
                for _ in 0..6 {
                    match receive.recv_timeout(Duration::from_secs(20)) {
                        Ok(value) => {
                            if value["stage"] == "reload" {
                                // The trusted controller still owns navigation without page-side IPC.
                                handle
                                    .get_webview("browser")
                                    .unwrap()
                                    .navigate(controlled_url.clone())
                                    .unwrap();
                            }
                            results.push(value);
                        }
                        Err(error) => {
                            results.push(json!({"timeout":error.to_string()}));
                            break;
                        }
                    }
                }
                result_send.send(results).unwrap();
                handle.exit(0);
            });
            Ok(())
        })
        .build(context)
        .unwrap();
    assert_eq!(app.run_return(|_, _| {}), 0);
    let results = result_receive.recv_timeout(Duration::from_secs(1)).unwrap();
    assert_eq!(results.len(), 6, "{results:?}");
    for stage in [
        "redirect",
        "navigation",
        "reload",
        "popup",
        "host-navigation",
    ] {
        let result = results
            .iter()
            .find(|result| result["stage"] == stage)
            .unwrap();
        assert_eq!(
            result,
            &json!({"stage": stage, "bridge":false, "native":false,
            "globalApi":false, "plugin":false, "browserScript":true})
        );
    }
    let native = results
        .iter()
        .find(|result| result["stage"] == "native")
        .unwrap();
    assert_eq!(native["bridge"], true);
    assert_eq!(native["native"], true);
    assert_eq!(native["plugin"], true);
}
