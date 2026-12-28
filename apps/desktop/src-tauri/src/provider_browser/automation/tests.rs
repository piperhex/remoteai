use super::{protocol, Action, Request};
use serde_json::json;

#[test]
fn browser_operations_reject_unscoped_tabs_and_arbitrary_execution() {
    for value in [
        json!({"threadId":"thread","command":{"action":"evaluate","script":"alert(1)"}}),
        json!({"threadId":"thread","command":{"action":"click","reference":"a"},"tabId":"main"}),
        json!({"threadId":"thread","command":{"action":"snapshot"}}),
        json!({"threadId":"../thread","command":{"action":"list"}}),
    ] {
        assert!(serde_json::from_value::<Request>(value)
            .map_or(true, |request| request.validate().is_err()));
    }
    let request: Request =
        serde_json::from_value(json!({"threadId":"thread","command":{"action":"list"}})).unwrap();
    assert!(request.validate().is_ok());
}

#[test]
fn bounded_input_and_keys_are_validated_before_native_dispatch() {
    let mut request = Request {
        thread_id: "thread".into(),
        tab_id: Some(uuid::Uuid::new_v4().to_string()),
        action: Action::Type {
            reference: "ref".into(),
            text: "a".repeat(16_001),
        },
    };
    assert!(request.validate().is_err());
    request.action = Action::Key { key: "F12".into() };
    assert!(request.validate().is_err());
    request.action = Action::Scroll { x: i32::MIN, y: 0 };
    assert!(request.validate().is_err());
    assert!(!protocol::identifier(""));
    assert!(protocol::identifier("thread-1"));
}

#[cfg(windows)]
#[tauri::command]
async fn manual_tab_visible(webview: tauri::Webview, id: uuid::Uuid) -> Result<bool, String> {
    let view = super::super::TabKind::Provider
        .child(&webview, id)
        .map_err(|e| e.to_string())?;
    let (send, receive) = tokio::sync::oneshot::channel();
    view.with_webview(move |native| {
        let mut visible = windows::core::BOOL::default();
        // SAFETY: Read the controller on its apartment; only the boolean leaves this callback.
        let result =
            unsafe { native.controller().IsVisible(&mut visible) }.map(|_| visible.as_bool());
        let _ = send.send(result);
    })
    .map_err(|e| e.to_string())?;
    receive
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

#[cfg(windows)]
#[tauri::command]
async fn fixture_tab_muted(
    webview: tauri::Webview,
    kind: super::super::TabKind,
    id: uuid::Uuid,
) -> Result<bool, String> {
    use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2_8;
    use windows::core::Interface;
    let view = kind.child(&webview, id).map_err(|e| e.to_string())?;
    let (send, receive) = tokio::sync::oneshot::channel();
    view.with_webview(move |native| {
        let mut muted = windows::core::BOOL::default();
        // SAFETY: Read the live controller on its owning apartment.
        let result = unsafe {
            native
                .controller()
                .CoreWebView2()
                .and_then(|core| core.cast::<ICoreWebView2_8>())
                .and_then(|core| core.IsMuted(&mut muted))
        };
        // The test may already have closed its page.
        let _ = send.send(result.map(|()| muted.as_bool()));
    })
    .map_err(|e| e.to_string())?;
    receive
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

#[cfg(windows)]
#[tauri::command]
async fn fixture_tray(window: tauri::Window, hidden: bool) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        if hidden {
            window.hide()?;
        } else {
            window.show()?;
        }
        super::media::sync_tray(&window, hidden);
        Ok::<_, tauri::Error>(())
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())
}

#[cfg(windows)]
#[test]
#[ignore = "interactive WebView test; requires Vite on 1552 and the preview fixture server on 1553"]
fn opens_conversation_browser() {
    use tauri::WebviewUrl;
    let mut context = tauri::generate_context!();
    context.config_mut().identifier = std::env::var("BROWSER_TEST_IDENTIFIER")
        .unwrap_or_else(|_| "dev.codex.switch.conversation-browser-smoke".into());
    let debug_port = std::env::var("BROWSER_TEST_DEBUG_PORT").unwrap_or_else(|_| "9333".into());
    let debug_port: u16 = debug_port.parse().expect("valid test debugging port");
    let child_port = std::env::var("BROWSER_TEST_CHILD_DEBUG_PORT")
        .map(|port| port.parse::<u16>().expect("valid child debugging port"))
        .unwrap_or(debug_port);
    for window in &mut context.config_mut().app.windows {
        window.create = false;
        window
            .additional_browser_args
            .get_or_insert_default()
            .push_str(&format!(" --remote-debugging-port={child_port}"));
    }
    let main_arguments = context.config().app.windows[0]
        .additional_browser_args
        .clone()
        .unwrap_or_default()
        .replace(
            &format!("--remote-debugging-port={child_port}"),
            &format!("--remote-debugging-port={debug_port}"),
        );
    let mut builder = tauri::Builder::default().any_thread();
    let port = if let Ok(port) = std::env::var("DESKTOP_OPEN_TEST_PORT") {
        // Keep file grants and second-instance messages confined to the isolated test profile.
        assert!(context
            .config()
            .identifier
            .starts_with("dev.codex.switch.open-test."));
        builder = builder
            .manage(crate::desktop_open::OpenQueue::startup(false))
            .manage(crate::codex_gui::GuiState::default())
            .manage(crate::codex_gui::file_preview::PreviewSessions::default())
            .manage(crate::ccs_import::ImportState::default())
            .manage(crate::codex_gui::notification_navigation::NavigationState::default())
            .plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
                crate::desktop_open::second_launch(app, &args, &cwd);
            }));
        port.parse::<u16>().unwrap()
    } else {
        1552
    };
    let origin = format!("http://127.0.0.1:{port}");
    context.config_mut().build.dev_url = Some(origin.parse().unwrap());
    builder
        .manage(super::State::default())
        .manage(super::media::TrayState::default())
        .manage(super::super::mappings::State::default())
        .manage(crate::codex_gui::web::WebEventState::default())
        .plugin(tauri_plugin_opener::init())
        .on_page_load(super::super::handle_page_load)
        .invoke_handler(tauri::generate_handler![
            crate::desktop_open::take_desktop_open,
            crate::desktop_open::read_desktop_open_file,
            crate::codex_gui::file_preview::codex_gui_open_file_preview,
            crate::codex_gui::file_preview::codex_gui_close_file_preview,
            crate::ccs_import::take_ccswitch_import_request,
            crate::codex_gui::notification_navigation::codex_gui_take_notification_navigation,
            crate::default_browser::is_default_browser,
            crate::codex_gui::browser_capture_smoke::browser_capture_tool,
            manual_tab_visible,
            fixture_tab_muted,
            fixture_tray,
            super::codex_gui_browser,
            super::codex_gui_browser_place,
            super::manual::provider_browser_interact,
            fixture_hit_target,
            fixture_set_minimized,
            fixture_tab_cloaked,
            super::super::mappings::configure_browser_mappings,
            super::super::provider_browser_sync,
            super::super::provider_browser_action,
            super::super::provider_browser_close,
            super::super::tab_windows::browser_move_tab,
            super::super::tab_windows::browser_position_tab_window,
            super::super::tab_windows::browser_tab_drag_visibility,
            super::super::zoom::browser_set_zoom,
            super::super::preview::provider_browser_preview,
            super::super::annotation::browser_annotation_menu,
            super::super::tab_memory::browser_tab_memory,
            super::super::extensions::panel::browser_extension_panel_place,
            super::super::overlays::browser_overlay_prepare,
            super::super::overlays::browser_overlay_place,
            super::super::overlays::browser_overlay_focus,
            super::super::overlays::fixture_size,
            super::super::passwords::provider_browser_password,
            super::super::inspector::browser_inspector,
            super::super::inspector::tests::open_inspector_fixture,
            super::super::inspector::windows::fixture::context_menu_fixture,
            super::super::inspector::windows::fixture::annotation_menu_fixture,
        ])
        .setup(move |app| {
            let query = "mode=local&native=1&origin=http://127.0.0.1:1553";
            let url = format!("{origin}/e2e/website-tabs-harness.html?{query}");
            let main = crate::webview_windows::builder(
                app.handle(),
                "main",
                WebviewUrl::External(url.parse()?),
            )
            .additional_browser_args(&main_arguments)
            // Match the production Windows host, including its fullscreen client-area calculation.
            .decorations(false)
            .title("Conversation browser verification")
            .inner_size(1440.0, 900.0)
            .focused(false);
            super::super::tab_windows::with_tab_windows(app.handle(), main).build()?;
            Ok(())
        })
        .run(context)
        .unwrap();
}

#[cfg(windows)]
#[tauri::command]
fn fixture_tab_cloaked(webview: tauri::Webview, window_id: uuid::Uuid) -> Result<bool, String> {
    use windows_sys::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED};
    let target = super::super::tab_windows::destination(&webview, Some(window_id))
        .map_err(|e| e.to_string())?;
    let hwnd = target.hwnd().map_err(|e| e.to_string())?;
    let mut cloak = 0u32;
    // SAFETY: The target owns this HWND and DWM writes one DWORD into the supplied buffer.
    let result = unsafe {
        DwmGetWindowAttribute(
            hwnd.0,
            DWMWA_CLOAKED as u32,
            (&raw mut cloak).cast(),
            std::mem::size_of_val(&cloak) as u32,
        )
    };
    if result < 0 {
        return Err(format!("Unable to read DWM cloak state: {result}"));
    }
    Ok(cloak != 0)
}

#[cfg(windows)]
#[tauri::command]
fn fixture_set_minimized(window: tauri::Window, minimized: bool) -> tauri::Result<()> {
    if minimized {
        window.minimize()
    } else {
        window.unminimize()
    }
}

#[cfg(windows)]
#[tauri::command]
fn fixture_hit_target(webview: tauri::Webview) -> Result<String, String> {
    use windows_sys::Win32::{
        Foundation::POINT,
        UI::WindowsAndMessaging::{ChildWindowFromPointEx, CWP_SKIPINVISIBLE},
    };
    let owner = webview.window().hwnd().map_err(|e| e.to_string())?;
    // SAFETY: Query the fixture's own client area, independent of other foreground windows.
    let hit =
        unsafe { ChildWindowFromPointEx(owner.0, POINT { x: 90, y: 132 }, CWP_SKIPINVISIBLE) };
    Ok(format!("{hit:p}"))
}

#[cfg(windows)]
#[test]
fn uninitialized_preview_container_has_no_input_area() {
    assert_eq!(
        super::parking::host_bounds().size.to_physical::<u32>(1.0),
        tauri::PhysicalSize::new(0, 0)
    );
}
