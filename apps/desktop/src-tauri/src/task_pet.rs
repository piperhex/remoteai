//! On-demand desktop companion. The main WebView owns the preference and task data.
use tauri::{
    webview::Color, AppHandle, Emitter, LogicalSize, Manager, Runtime, Webview, WebviewUrl,
    WebviewWindow, Window, WindowEvent,
};

#[cfg(windows)]
mod canvas;
mod dimensions;
#[cfg(windows)]
mod hit_region;
#[cfg(test)]
mod ipc_tests;
#[cfg(all(test, windows))]
mod native_test;
mod placement;

const LABEL: &str = "task-pet";
const WINDOW_ERROR: &str = "taskPetWindowUnavailable";
static WINDOW_CHANGE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

#[derive(Default, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PanelLayout {
    below: bool,
    align_left: bool,
    available: f64,
}

fn window_error(error: impl std::fmt::Display) -> &'static str {
    eprintln!("task pet window: {error}");
    WINDOW_ERROR
}

fn require_label<R: Runtime>(webview: &Webview<R>, label: &str) -> Result<(), &'static str> {
    (webview.label() == label).then_some(()).ok_or(WINDOW_ERROR)
}

#[tauri::command]
pub(crate) async fn set_task_pet_open<R: Runtime>(
    webview: Webview<R>,
    open: bool,
    size: Option<u16>,
    usage: Option<bool>,
) -> Result<(), &'static str> {
    // Browser tabs can share the main window. Only the main webview owns the pet preference.
    require_label(&webview, "main")?;
    let size = dimensions::window_size(size, false, usage.unwrap_or(false))?;
    let _change = WINDOW_CHANGE.lock().await;
    let app = webview.app_handle().clone();
    match (open, app.get_webview_window(LABEL)) {
        (true, None) => tauri::async_runtime::spawn_blocking(move || create(&app, size))
            .await
            .map_err(window_error)?,
        (false, Some(existing)) => {
            tauri::async_runtime::spawn_blocking(move || {
                if let Err(error) = placement::save(&existing) {
                    eprintln!("task pet position: {error}");
                }
                existing.destroy()
            })
            .await
            .map_err(window_error)?
            .map_err(window_error)?;
            // destroy() queues native teardown. A subsequent enable must see the label as available.
            let removed = async {
                while app.get_webview_window(LABEL).is_some() {
                    tokio::time::sleep(std::time::Duration::from_millis(10)).await;
                }
            };
            tokio::time::timeout(std::time::Duration::from_secs(3), removed)
                .await
                .map_err(window_error)
        }
        _ => Ok(()),
    }
}

fn create<R: Runtime>(app: &AppHandle<R>, size: LogicalSize<f64>) -> Result<(), &'static str> {
    #[cfg(windows)]
    let url = canvas::url();
    #[cfg(not(windows))]
    let url = "task-pet.html#task-pet";
    let window = crate::webview_windows::builder(app, LABEL, WebviewUrl::App(url.into()))
        .title("Remote AI")
        .inner_size(size.width, size.height)
        .visible(false)
        .focused(false)
        .resizable(false)
        .maximizable(false)
        .minimizable(false)
        .decorations(false)
        .shadow(false)
        .transparent(true)
        .background_color(Color(0, 0, 0, 0))
        .always_on_top(true)
        .skip_taskbar(true)
        .build()
        .map_err(window_error)?;
    let show = || {
        placement::restore(&window, size)?;
        #[cfg(windows)]
        hit_region::apply(&window, [0; 4], None)?;
        placement::remember_moves(&window)?;
        window.show()
    };
    if let Err(error) = show() {
        if let Err(cleanup) = window.destroy() {
            window_error(cleanup);
        }
        return Err(window_error(error));
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn resize_task_pet_window<R: Runtime>(
    window: WebviewWindow<R>,
    expanded: bool,
    size: Option<u16>,
    usage: Option<bool>,
) -> Result<Option<PanelLayout>, &'static str> {
    require_label(window.as_ref(), LABEL)?;
    let size = dimensions::window_size(size, expanded && !cfg!(windows), usage.unwrap_or(false))?;
    let _change = WINDOW_CHANGE.lock().await;
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(windows)]
        {
            canvas::update(&window, size).map(Some)
        }
        #[cfg(not(windows))]
        {
            resize(&window, size).map(|()| None)
        }
    })
    .await
    .map_err(window_error)?
    .map_err(window_error)
}

#[cfg(not(windows))]
fn resize<R: Runtime>(window: &WebviewWindow<R>, size: LogicalSize<f64>) -> tauri::Result<()> {
    let target = size.to_physical::<u32>(window.scale_factor()?);
    let monitor = window.current_monitor()?;
    let target = placement::fit_size(target, monitor.as_ref().map(|m| m.work_area().size));
    let current = window.inner_size()?;
    if current == target {
        return Ok(());
    }
    let previous = window.outer_position()?;
    let anchor = tauri::PhysicalPosition::new(
        previous.x + current.width as i32 - target.width as i32,
        previous.y + current.height as i32 - target.height as i32,
    );
    let point = monitor.map_or(anchor, |m| {
        let area = m.work_area();
        placement::fit_inside(anchor, target, area.position, area.size)
    });
    placement::set_bounds(window, point, target)
}

#[cfg(windows)]
#[tauri::command]
pub(crate) async fn set_task_pet_hit_region<R: Runtime>(
    window: WebviewWindow<R>,
    body: [i32; 4],
    panel: Option<[i32; 4]>,
) -> Result<(), &'static str> {
    require_label(window.as_ref(), LABEL)?;
    // Creation installs an empty region before showing the window. Apply measured bounds after it.
    let _change = WINDOW_CHANGE.lock().await;
    tauri::async_runtime::spawn_blocking(move || hit_region::apply(&window, body, panel))
        .await
        .map_err(window_error)?
        .map_err(window_error)
}

#[tauri::command]
pub(crate) async fn drag_task_pet_window<R: Runtime>(
    window: WebviewWindow<R>,
) -> Result<(), &'static str> {
    require_label(window.as_ref(), LABEL)?;
    window.start_dragging().map_err(window_error)
}

#[tauri::command]
pub(crate) async fn focus_task_pet_main<R: Runtime>(
    window: WebviewWindow<R>,
) -> Result<(), &'static str> {
    require_label(window.as_ref(), LABEL)?;
    let main = window.get_window("main").ok_or(WINDOW_ERROR)?;
    main.unminimize().map_err(window_error)?;
    main.show().map_err(window_error)?;
    main.set_focus().map_err(window_error)
}

pub(crate) fn handle_close<R: Runtime>(window: &Window<R>, event: &WindowEvent) {
    if window.label() != LABEL || !matches!(event, WindowEvent::CloseRequested { .. }) {
        return;
    }
    // Allow the OS close and turn off the main window's saved preference as well.
    if let Err(error) = window.emit_to("main", "task-pet-dismiss", ()) {
        window_error(error);
    }
}
