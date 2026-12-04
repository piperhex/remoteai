use super::*;
use serde_json::{json, Value};
use tauri::{
    ipc::CallbackFn,
    test::{assert_ipc_response, mock_builder, mock_context, noop_assets, INVOKE_KEY},
    webview::{InvokeRequest, WebviewBuilder},
    LogicalPosition, WebviewWindowBuilder,
};

fn request(command: &str, payload: Value) -> InvokeRequest {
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
        body: payload.into(),
        headers: Default::default(),
        invoke_key: INVOKE_KEY.into(),
    }
}

#[test]
fn pet_commands_work_from_their_own_webviews_with_a_browser_tab_attached() {
    let app = mock_builder()
        .invoke_handler(tauri::generate_handler![
            set_task_pet_open,
            focus_task_pet_main
        ])
        .build(mock_context(noop_assets()))
        .unwrap();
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
    assert_ipc_response(
        &main,
        request("set_task_pet_open", json!({ "open": false })),
        Ok(Value::Null),
    );
    assert_eq!(
        tauri::async_runtime::block_on(set_task_pet_open(tab, true, None, None)),
        Err(WINDOW_ERROR)
    );
    let pet = WebviewWindowBuilder::new(&app, LABEL, Default::default())
        .build()
        .unwrap();
    assert_ipc_response(
        &main,
        request("set_task_pet_open", json!({ "open": true })),
        Ok(Value::Null),
    );
    assert_ipc_response(
        &pet,
        request("focus_task_pet_main", json!({})),
        Ok(Value::Null),
    );
}
