use super::*;
use serde_json::{json, Value};
use tauri::{
    ipc::{CallbackFn, InvokeResponseBody},
    test::{get_ipc_response, mock_builder, mock_context, noop_assets, MockRuntime, INVOKE_KEY},
    webview::{InvokeRequest, WebviewBuilder},
    LogicalPosition, LogicalSize, WebviewWindow, WebviewWindowBuilder,
};

fn request(command: &str, body: Value) -> InvokeRequest {
    let origin = if cfg!(windows) {
        "http://tauri.localhost"
    } else {
        "tauri://localhost"
    };
    InvokeRequest {
        cmd: command.into(),
        callback: CallbackFn(0),
        error: CallbackFn(1),
        url: origin.parse().unwrap(),
        body: body.into(),
        headers: Default::default(),
        invoke_key: INVOKE_KEY.into(),
    }
}

fn main_view(manager: Manager) -> (tauri::App<MockRuntime>, WebviewWindow<MockRuntime>) {
    let app = mock_builder()
        .manage(manager)
        .manage(workspaces::Registry::default())
        .invoke_handler(tauri::generate_handler![
            android_display,
            android_display_read,
            workspaces::android_workspace
        ])
        .build(mock_context(noop_assets()))
        .unwrap();
    let main = WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .unwrap();
    (app, main)
}

#[test]
fn unregistered_webview_cannot_dispatch_android_commands_or_read_media() {
    let (_app, main) = main_view(Manager::default());
    let child = main
        .as_ref()
        .window()
        .add_child(
            WebviewBuilder::new("browser-tab", Default::default()),
            LogicalPosition::new(0., 0.),
            LogicalSize::new(100., 100.),
        )
        .unwrap();
    let child = Box::new(child);
    let id = "20913509-e96c-4c6f-8313-f6d916678a81";
    for (command, args) in [
        (
            "android_display",
            json!({"request":{"action":"attach","id":id,"audio":false}}),
        ),
        (
            "android_display_read",
            json!({"reader":{"id":id,"binding":id,"sequence":1}}),
        ),
    ] {
        let main_error = get_ipc_response(&main, request(command, args.clone())).unwrap_err();
        assert_eq!(main_error, json!("client.androidDisplay.closed"));
        let child_error = get_ipc_response(&child, request(command, args)).unwrap_err();
        assert_eq!(child_error, json!("client.androidDisplay.unavailable"));
    }
    let inspect = || {
        request(
            "android_workspace",
            json!({"request":{
                "scope":"local","actor":"main","action":{"kind":"inspect"}
            }}),
        )
    };
    let result = get_ipc_response(&main, inspect())
        .unwrap()
        .deserialize::<Value>()
        .unwrap();
    assert_eq!(result["windows"][0]["id"], json!("main"));
    assert_eq!(
        get_ipc_response(&child, inspect()).unwrap_err(),
        json!("client.androidDisplay.unavailable")
    );
}

#[test]
fn dashboard_with_browser_tab_can_still_move_android_tabs() {
    let (app, main) = main_view(Manager::default());
    park_child(app.handle());
    let run = |action: Value| {
        let body = json!({"request":{"scope":"local","actor":"main","action":action}});
        get_ipc_response(&main, request("android_workspace", body))
            .unwrap()
            .deserialize::<Value>()
            .unwrap()
    };
    let ids = [uuid::Uuid::new_v4(), uuid::Uuid::new_v4()];
    run(json!({"kind":"sync","catalog":{"ids":ids,"live":ids}}));
    let layout = run(json!({"kind":"move","id":ids[1],"target":"main","index":0,"all":false}));
    assert_eq!(layout["windows"][0]["tabs"], json!([ids[1], ids[0]]));
}

#[test]
fn missing_native_input_lease_is_rejected_before_session_dispatch() {
    let (_app, main) = main_view(Manager::default());
    let id = "20913509-e96c-4c6f-8313-f6d916678a81";
    let input = request(
        "android_display",
        json!({"request":{
            "action":"input","id":id,"binding":id,"sequence":1,
            "events":[{"kind":"key","code":4,"down":true,"meta":0}]
        }}),
    );
    assert_eq!(
        get_ipc_response(&main, input).unwrap_err(),
        json!("client.androidDisplay.replaced")
    );
}

#[test]
fn a_relayed_click_uses_the_host_session_even_without_a_local_viewing_window() {
    let (_app, main) = main_view(Manager::default());
    let id = "20913509-e96c-4c6f-8313-f6d916678a81";
    let input = request(
        "android_display",
        json!({"remoteOwner":"viewer", "request":{
            "action":"input","id":id,"binding":id,"sequence":1,
            "events":[{"kind":"touch","action":0,"x":12,"y":34,"width":720,"height":1280}]
        }}),
    );
    // An unknown display is closed. The host's empty desktop layout must not report a takeover.
    assert_eq!(
        get_ipc_response(&main, input).unwrap_err(),
        json!("client.androidDisplay.closed")
    );
}

#[test]
#[ignore = "requires the isolated Android gesture test app"]
fn remote_input_survives_an_empty_local_layout_and_rejects_stale_owners() {
    let serial = std::env::var("REMOTEAI_ANDROID_EMULATOR").unwrap();
    assert!(serial
        .strip_prefix("emulator-")
        .unwrap()
        .parse::<u16>()
        .is_ok());
    let manager = Manager::default();
    let (_app, main) = main_view(manager.clone());
    let call = |owner: &str, body: Value| {
        let args = json!({"remoteOwner":owner,"request":body});
        get_ipc_response(&main, request("android_display", args))
            .map(|data| data.deserialize::<Value>().unwrap())
    };
    let tab = call("viewer", json!({
        "action":"open","serial":serial,"package":"ai.remote.display.test.gestures",
        "config":{"width":720,"height":1280,"dpi":300,"fps":60,"bitrate":6000000,"codec":"h264","fit":false}
    })).unwrap();
    let id = &tab["id"];
    let attach = |owner| call(owner, json!({"action":"attach","id":id,"audio":false})).unwrap();
    let click = |owner, token: &Value| {
        call(
            owner,
            json!({
                "action":"input","id":id,"binding":token["binding"],"sequence":1,"events":[
                    {"kind":"touch","action":0,"x":180,"y":320,"width":720,"height":1280},
                    {"kind":"touch","action":1,"x":180,"y":320,"width":720,"height":1280}
                ]
            }),
        )
    };
    let first = attach("viewer");
    let replaced = json!("client.androidDisplay.replaced");
    assert_eq!(click("other", &first).unwrap_err(), replaced);
    click("viewer", &first).unwrap();
    let second = attach("other");
    assert_eq!(click("viewer", &first).unwrap_err(), replaced);
    click("other", &second).unwrap();
    manager.shutdown();
}

#[test]
#[ignore = "requires an authorized Android phone and one explicitly selected launcher package"]
fn physical_app_media_is_a_binary_tauri_response() {
    let manager = Manager::default();
    let (_app, main) = main_view(manager.clone());
    let call = |body| {
        get_ipc_response(&main, request("android_display", json!({"request":body})))
            .unwrap()
            .deserialize::<Value>()
            .unwrap()
    };
    let tab = call(json!({
        "action":"open","serial":std::env::var("REMOTEAI_ANDROID_SERIAL").unwrap(),
        "package":std::env::var("REMOTEAI_ANDROID_FIRST").unwrap(),
        "config":{"width":720,"height":1280,"dpi":300,"fps":60,"bitrate":6000000,"codec":"h264","fit":false}
    }));
    let id = &tab["id"];
    let token = call(json!({"action":"attach","id":id,"audio":false}));
    let result = get_ipc_response(
        &main,
        request(
            "android_display_read",
            json!({
                "reader":{"id":id,"binding":token["binding"],"sequence":1}
            }),
        ),
    )
    .unwrap();
    manager.shutdown();
    let InvokeResponseBody::Raw(bytes) = result else {
        panic!("expected raw IPC");
    };
    assert!(bytes.len() > 18);
    assert_eq!(bytes[1], 1, "new viewers must receive a key frame first");
}

/// Reproduce a parked built-in browser tab without loading a site or giving it IPC access.
fn park_child<R: Runtime>(app: &tauri::AppHandle<R>) {
    use tauri::Manager as _;
    let dashboard = app.get_window("main").unwrap();
    let url = tauri::WebviewUrl::External("about:blank".parse().unwrap());
    let tab = dashboard
        .add_child(
            crate::webview_windows::child_builder(app, "browser-tab", url)
                .disable_tauri_bridge()
                .focused(false),
            LogicalPosition::new(-1024., 0.),
            LogicalSize::new(1., 1.),
        )
        .unwrap();
    tab.hide().unwrap();
    assert_eq!(dashboard.webviews().len(), 2);
}

#[cfg(windows)]
#[tauri::command]
async fn park_browser_tab(app: tauri::AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || park_child(&app))
        .await
        .map_err(|error| error.to_string())
}

/// Use the configured main WebView and the actual exit worker, without starting account or tray services.
#[cfg(windows)]
#[test]
#[ignore = "requires the isolated Windows driver in scripts/test-android-display-native.mjs"]
fn windows_dashboard() {
    use crate::gui_terminal;
    use std::sync::Arc;
    use tauri::Manager as _;

    let id = std::env::var("REMOTEAI_ANDROID_TEST_ID").unwrap();
    let id = uuid::Uuid::parse_str(&id).unwrap();
    let port: u16 = std::env::var("REMOTEAI_ANDROID_TEST_PORT")
        .unwrap()
        .parse()
        .unwrap();
    let mut context = tauri::generate_context!();
    let config = context.config_mut();
    config.identifier = format!("dev.codex.switch.display-test.{id}");
    config.build.dev_url = Some(format!("http://127.0.0.1:{port}").parse().unwrap());
    assert_eq!(config.app.windows.len(), 1);
    let main = &mut config.app.windows[0];
    assert_eq!(main.label, "main");
    main.url = tauri::WebviewUrl::App("display-test.html".into());
    main.center = false;
    main.focus = false;
    main.skip_taskbar = true;
    main.x = Some(-30000.0);
    main.y = Some(0.0);
    tauri::Builder::default()
        .any_thread()
        .manage(Manager::default())
        .manage(workspaces::Registry::default())
        .manage(Arc::new(gui_terminal::TerminalState::default()))
        .invoke_handler(tauri::generate_handler![
            android_display,
            android_display_read,
            workspaces::android_workspace,
            park_browser_tab,
            crate::floating_bubble::show_dashboard_from_bubble
        ])
        .setup(|app| {
            assert_eq!(app.webview_windows().len(), 1);
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                // Also request orderly cleanup if the parent test driver closes the pipe unexpectedly.
                let _ = std::io::stdin().read_line(&mut String::new());
                handle.exit(0);
            });
            Ok(())
        })
        .build(context)
        .unwrap()
        .run(|app, event| {
            if let tauri::RunEvent::ExitRequested { api, .. } = event {
                gui_terminal::defer_exit(app, &api);
            }
        });
}
