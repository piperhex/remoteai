use std::time::Duration;

use super::*;
use tauri::AppHandle;

#[test]
fn main_can_update_tray_with_an_embedded_browser_tab() {
    use serde_json::json;
    use tauri::{
        ipc::CallbackFn,
        test::{assert_ipc_response, mock_builder, mock_context, noop_assets, INVOKE_KEY},
        webview::{InvokeRequest, WebviewBuilder},
        LogicalPosition, LogicalSize, WebviewWindowBuilder,
    };

    let app = mock_builder()
        .invoke_handler(tauri::generate_handler![lounge_tray_update])
        .build(mock_context(noop_assets()))
        .unwrap();
    let (events, mut incoming) = mpsc::unbounded_channel();
    app.manage(TrayState {
        events,
        snapshot: watch::channel(Arc::new(Snapshot::default())).1,
        has_messages: Arc::new(AtomicBool::new(false)),
    });
    let main = WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .unwrap();
    let tab = main
        .as_ref()
        .window()
        .add_child(
            WebviewBuilder::new("browser-tab", Default::default()),
            LogicalPosition::new(0., 0.),
            LogicalSize::new(100., 100.),
        )
        .unwrap();
    let request = || InvokeRequest {
        cmd: "lounge_tray_update".into(),
        callback: CallbackFn(0),
        error: CallbackFn(1),
        url: "http://tauri.localhost".parse().unwrap(),
        body: json!({ "messages": { "messages": [{ "key": "unread", "senderId": "peer",
            "sentAt": "2026-11-28T00:00:00Z", "text": "hello", "imageCount": 0 }],
            "senders": { "peer": { "name": "Peer" } } } })
        .into(),
        headers: Default::default(),
        invoke_key: INVOKE_KEY.into(),
    };
    assert_ipc_response(&main, request(), Ok(()));
    assert!(
        matches!(incoming.try_recv(), Ok(Event::Update(value)) if value.messages[0].key == "unread")
    );
    assert_ipc_response(
        &Box::new(tab),
        request(),
        Err("unexpected lounge tray caller"),
    );
    assert!(incoming.try_recv().is_err());
}

#[tauri::command]
fn cloud_lounge_ticket() -> serde_json::Value {
    serde_json::json!({ "ticket": "tray-fixture" })
}

#[test]
#[ignore = "requires an interactive Windows desktop and Vite on port 1489"]
fn opening_tray_messages_consumes_only_the_selected_entry() {
    let mut context = tauri::generate_context!();
    context.config_mut().identifier = "dev.codex.switch.lounge-tray-smoke".into();
    context.config_mut().build.dev_url = Some("http://127.0.0.1:1489".parse().unwrap());
    for window in &mut context.config_mut().app.windows {
        window.create = false;
    }
    let (sender, receiver) = std::sync::mpsc::channel();
    tauri::Builder::default()
        .any_thread()
        .invoke_handler(tauri::generate_handler![
            cloud_lounge_ticket,
            lounge_tray_update,
            lounge_tray_snapshot,
            lounge_tray_present,
            lounge_tray_activate,
        ])
        .setup(move |app| {
            super::super::setup(app)?;
            let app = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                let result = tokio::time::timeout(Duration::from_secs(180), exercise(&app))
                    .await
                    .map_err(|_| "open the older tray message first, then open the newest".into())
                    .and_then(|result| result);
                sender.send(result).unwrap();
                app.exit(0);
            });
            Ok(())
        })
        .build(context)
        .unwrap()
        .run_return(|_, _| {});
    receiver.recv().unwrap().unwrap();
}

fn open_fixture_with_browser_tab(app: &AppHandle) -> tauri::Result<()> {
    let blank = tauri::WebviewUrl::External("about:blank".parse().unwrap());
    let main = crate::webview_windows::builder(app, "main", blank.clone())
        .visible(false)
        .build()?;
    let tab =
        crate::webview_windows::child_builder(app, "browser-tab", blank).disable_tauri_bridge();
    main.as_ref()
        .window()
        .add_child(
            tab,
            tauri::LogicalPosition::new(0., 0.),
            tauri::LogicalSize::new(100., 100.),
        )?
        .hide()?;
    let url = app
        .config()
        .build
        .dev_url
        .as_ref()
        .unwrap()
        .join("e2e/lounge-tray-harness.html")
        .unwrap();
    main.navigate(url)
}

async fn exercise(app: &AppHandle) -> Result<(), String> {
    open_fixture_with_browser_tab(app).map_err(|error| error.to_string())?;
    let state = app.state::<TrayState>();
    wait_for_private_messages(&state).await?;
    eprintln!("both eligible tray messages arrived; click the older message first");
    let mut opened = false;
    let mut consumed_one = false;
    loop {
        tokio::time::sleep(Duration::from_millis(50)).await;
        let visible = app
            .get_webview_window(LABEL)
            .map(|window| window.is_visible())
            .transpose()
            .map_err(|error| error.to_string())?
            .unwrap_or(false);
        opened |= visible;
        let snapshot = state.snapshot.borrow();
        let messages = &snapshot.messages.messages;
        match messages.as_slice() {
            [remaining] if !consumed_one => {
                if !opened || !remaining.text.contains("第二条") {
                    return Err("opening the older message did not leave the newer reminder".into());
                }
                consumed_one = true;
                eprintln!(
                    "the older reminder was consumed; hover again and click the newest message"
                );
            }
            [] if opened && consumed_one && !visible => return Ok(()),
            [] => return Err("opening the first tray message cleared all the reminders".into()),
            _ => {}
        }
    }
}

async fn wait_for_private_messages(state: &TrayState) -> Result<(), String> {
    tokio::time::timeout(Duration::from_secs(45), async {
        loop {
            tokio::time::sleep(Duration::from_millis(50)).await;
            let snapshot = state.snapshot.borrow();
            let entries = &snapshot.messages;
            if entries.messages.len() < 2 {
                continue;
            }
            let valid_messages = entries.messages.len() == 2
                && entries
                    .messages
                    .iter()
                    .all(|message| message.sender_id == "sender");
            let valid_avatar = entries
                .senders
                .get("sender")
                .is_some_and(|sender| sender.avatar.is_some());
            return (valid_messages && valid_avatar)
                .then_some(())
                .ok_or_else(|| "the tray received unexpected messages or avatar data".into());
        }
    })
    .await
    .map_err(|_| "private messages never reached Windows tray IPC".to_owned())?
}
