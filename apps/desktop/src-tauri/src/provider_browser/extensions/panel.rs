//! Extension surfaces retain the unprivileged browser profile in local and connected viewers.
#[cfg(windows)]
mod events;
mod input;
mod page;
mod sessions;
mod size;
use super::{Error, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Manager, Webview};

const PREFIX: &str = "browser-panel-";
const MAX_PANELS: usize = 8;
const PARK_X: f64 = -32_768.0;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum Command {
    Open(Box<page::Open>),
    Close,
    Reload,
    Capture,
    Measure,
    Activity { active: bool },
    Resize { width: f64, height: f64 },
    Click { x: f64, y: f64 },
    Text { text: String },
    Key { key: String },
    Scroll { x: f64, y: f64, delta: f64 },
}

fn label(session: &str) -> Result<String> {
    let id = uuid::Uuid::parse_str(session).map_err(|_| Error::Invalid)?;
    Ok(format!("{PREFIX}{id}"))
}

fn view(app: &AppHandle, session: &str) -> Result<Webview> {
    app.get_webview(&label(session)?).ok_or(Error::Missing)
}

pub(crate) async fn execute(app: AppHandle, session: String, command: Command) -> Result<Value> {
    label(&session)?;
    // Serialize input, captures and teardown. No synchronous lock is held on the UI thread.
    static SERIAL: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let _guard = SERIAL.lock().await;
    if let Command::Measure = command {
        let browser = view(&app, &session)?;
        if !sessions::is_popup(&app, browser.label())? {
            return Err(Error::Invalid);
        }
        return Ok(json!({"popupSize":size::measure(&browser).await?}));
    }
    if let Command::Capture = command {
        let image = super::super::automation::capture_image(view(&app, &session)?)
            .await
            .map_err(|_| Error::Engine)?;
        return Ok(json!({"result":{"image":image}}));
    }
    if matches!(
        command,
        Command::Click { .. } | Command::Text { .. } | Command::Key { .. } | Command::Scroll { .. }
    ) {
        return input::execute(&view(&app, &session)?, command).await;
    }
    // Keep enable/remove and opening a surface ordered through creation as well as validation.
    let _catalog = if matches!(command, Command::Open(_)) {
        Some(super::CATALOG_LOCK.lock().await)
    } else {
        None
    };
    tauri::async_runtime::spawn_blocking(move || perform(&app, &session, command))
        .await
        .map_err(|_| Error::Engine)?
}

fn perform(app: &AppHandle, session: &str, command: Command) -> Result<Value> {
    match command {
        Command::Open(request) => {
            let page = page::Page::resolve(app, *request)?;
            open(app, session, &page)?;
            if page.is_popup() {
                return Ok(json!({"panelActivity":true,"popupSize":size::INITIAL}));
            }
            return Ok(json!({"panelActivity": true}));
        }
        Command::Activity { active } => {
            let browser = view(app, session)?;
            if active {
                // Remote sessions render offscreen only while a viewer needs screenshots.
                browser
                    .set_position(tauri::LogicalPosition::new(PARK_X, 0.0))
                    .map_err(|_| Error::Engine)?;
                browser.show().map_err(|_| Error::Engine)?;
            } else {
                hide(&browser)?;
            }
        }
        Command::Close => {
            let label = label(session)?;
            if let Some(browser) = app.get_webview(&label) {
                browser.close().map_err(|_| Error::Engine)?;
            }
            sessions::forget(app, &label)?;
        }
        Command::Reload => view(app, session)?
            .eval("location.reload()")
            .map_err(|_| Error::Engine)?,
        Command::Resize { width, height } => {
            let bounds = super::super::Bounds {
                x: 0.0,
                y: 0.0,
                width,
                height,
            };
            if !super::super::valid_bounds(bounds) || width > 4096.0 || height > 4096.0 {
                return Err(Error::Invalid);
            }
            view(app, session)?
                .set_size(tauri::LogicalSize::new(width, height))
                .map_err(|_| Error::Engine)?;
        }
        _ => return Err(Error::Invalid),
    }
    Ok(json!({}))
}

fn open(app: &AppHandle, session: &str, page: &page::Page) -> Result<()> {
    let label = label(session)?;
    if let Some(browser) = app.get_webview(&label) {
        return page.reopen(&browser);
    }
    if app
        .webviews()
        .keys()
        .filter(|label| label.starts_with(PREFIX))
        .count()
        >= MAX_PANELS
    {
        return Err(Error::Engine);
    }
    let owner = app.get_webview("main").ok_or(Error::Engine)?;
    let builder = crate::webview_windows::child_builder(
        app,
        &label,
        tauri::WebviewUrl::External(page.address.clone()),
    )
    .disable_tauri_bridge()
    .data_directory(
        app.path()
            .app_data_dir()
            .map_err(|_| Error::Storage)?
            .join("browser-profile"),
    )
    .general_autofill_enabled(false)
    .browser_extensions_enabled(true)
    .on_download(|_, _| false);
    let (width, height) = if page.is_popup() {
        (size::INITIAL.width, size::INITIAL.height)
    } else {
        (380, 700)
    };
    let _browser = owner
        .window()
        .add_child(
            page.builder(builder, app, session),
            tauri::LogicalPosition::new(PARK_X, 0.0),
            tauri::LogicalSize::new(width, height),
        )
        .map_err(|_| Error::Engine)?;
    #[cfg(windows)]
    if let Err(error) = events::install(&_browser, session, page) {
        _browser.close().map_err(|_| Error::Engine)?;
        return Err(error);
    }
    #[cfg(target_os = "macos")]
    if super::super::overlays::page_attached(&_browser).is_err() {
        _browser.close().map_err(|_| Error::Engine)?;
        return Err(Error::Engine);
    }
    sessions::remember(app, label, page)?;
    Ok(())
}

#[cfg(windows)]
pub(super) fn close_extension(app: &AppHandle, id: &str) -> Result<()> {
    for label in sessions::for_extension(app, id)? {
        if let Some(browser) = app.get_webview(&label) {
            browser.close().map_err(|_| Error::Engine)?;
        }
        sessions::forget(app, &label)?;
    }
    Ok(())
}

fn hide(browser: &Webview) -> Result<()> {
    browser.hide().map_err(|_| Error::Engine)?;
    #[cfg(windows)]
    browser
        .with_webview(|native| {
            use webview2_com::{
                Microsoft::Web::WebView2::Win32::ICoreWebView2_3, TrySuspendCompletedHandler,
            };
            use windows::core::Interface;
            // SAFETY: Tauri runs this closure on the owning COM apartment. WebView2 owns the
            // completion callback and automatically resumes a suspended document when shown.
            let suspend = unsafe {
                native
                    .controller()
                    .CoreWebView2()
                    .and_then(|core| core.cast::<ICoreWebView2_3>())
                    .and_then(|core| {
                        core.TrySuspend(&TrySuspendCompletedHandler::create(Box::new(
                            |_, _| Ok(()),
                        )))
                    })
            };
            if let Err(error) = suspend {
                eprintln!("Hidden browser panel suspension unavailable: {error}");
            }
        })
        .map_err(|_| Error::Engine)?;
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Placement {
    session: String,
    bounds: super::super::Bounds,
    visible: bool,
}

#[tauri::command]
pub(crate) async fn browser_extension_panel_place(
    webview: Webview,
    request: Placement,
) -> std::result::Result<(), String> {
    if webview.label() != "main" {
        return Err(Error::Invalid.to_string());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let browser = view(webview.app_handle(), &request.session)?;
        let bounds = request.bounds;
        if !super::super::valid_bounds(bounds) {
            return Err(Error::Invalid);
        }
        if !request.visible {
            return hide(&browser);
        }
        super::super::platform::set_content_bounds(&browser, bounds).map_err(|_| Error::Engine)?;
        browser.show().map_err(|_| Error::Engine)?;
        if sessions::focus_on_show(webview.app_handle(), browser.label())? {
            #[cfg(windows)]
            events::local_focus(&browser, &request.session)?;
            browser.set_focus().map_err(|_| Error::Engine)?;
        }
        Ok(())
    })
    .await
    .map_err(|_| Error::Engine.to_string())?
    .map_err(|error| error.to_string())
}
