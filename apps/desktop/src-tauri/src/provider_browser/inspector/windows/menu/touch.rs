//! A WebView2 touch hold does not consistently produce ContextMenuRequested on ordinary page content.
use crate::provider_browser::{annotation, automation::devtools};
use serde::Deserialize;
use tauri::Manager;
use webview2_com::{
    take_pwstr, AddScriptToExecuteOnDocumentCreatedCompletedHandler,
    Microsoft::Web::WebView2::Win32::ICoreWebView2, WebMessageReceivedEventHandler,
};
use windows::core::{Result, HSTRING, PWSTR};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Hold {
    key: uuid::Uuid,
    x: f64,
    y: f64,
}

pub(super) fn install(core: &ICoreWebView2, app: tauri::AppHandle, label: String) -> Result<()> {
    let key = uuid::Uuid::new_v4();
    let script = include_str!("touch.js").replace("__GESTURE_KEY__", &key.to_string());
    // Installed before the first navigation. The private token and original sender stay in the top document's closure.
    unsafe {
        core.AddScriptToExecuteOnDocumentCreated(
            &HSTRING::from(script),
            &AddScriptToExecuteOnDocumentCreatedCompletedHandler::create(Box::new(|result, _| {
                result
            })),
        )?;
        core.add_WebMessageReceived(
            &WebMessageReceivedEventHandler::create(Box::new(move |_, args| {
                let Some(args) = args else { return Ok(()) };
                let mut raw = PWSTR::null();
                if args.TryGetWebMessageAsString(&mut raw).is_err() {
                    return Ok(());
                }
                let raw = take_pwstr(raw);
                if raw.len() > 180 || annotation::current(&label).is_none() {
                    return Ok(());
                }
                let Ok(hold) = serde_json::from_str::<Hold>(&raw) else {
                    return Ok(());
                };
                if hold.key != key || hold.x < 0.0 || hold.y < 0.0 {
                    return Ok(());
                }
                let Some(view) = app.get_webview(&label) else {
                    return Ok(());
                };
                tauri::async_runtime::spawn(open_menu(view, hold));
                Ok(())
            })),
            &mut 0,
        )
    }
}

async fn open_menu(view: tauri::Webview, hold: Hold) {
    for kind in ["mousePressed", "mouseReleased"] {
        let input = serde_json::json!({"type":kind, "x":hold.x, "y":hold.y, "button":"right",
            "buttons":if kind == "mousePressed" {2} else {0}, "clickCount":1});
        if devtools::call(&view, "Input.dispatchMouseEvent", input)
            .await
            .is_err()
        {
            break;
        }
    }
}
