//! Conversation-owned browser automation. Remote pages never receive Tauri capabilities.
#[cfg(windows)]
pub(in crate::provider_browser) mod devtools;
mod events;
pub(crate) mod finish;
pub(crate) mod manual;
mod page;
mod protocol;
mod references;
mod registry;
mod screenshot;
#[cfg(test)]
mod tests;
#[cfg(any(target_os = "linux", target_os = "macos"))]
mod webkit_snapshot;

pub(crate) use protocol::{Action, Request};
pub(crate) use registry::State;
pub(super) use screenshot::{capture_image, BrowserImage};
use serde_json::{json, Value};
use tauri::{AppHandle, Manager, Webview};

#[derive(Debug, thiserror::Error)]
pub(crate) enum Error {
    #[error("market.browserInvalidUrl")]
    Invalid,
    #[error("market.browserFailed")]
    Unavailable,
    #[error("market.browserTabUnavailable")]
    Missing,
    #[error("market.browserStaleReference")]
    Stale,
    #[error("market.browserLimit")]
    Limit,
    #[error("{0}")]
    Extensions(#[from] super::extensions::Error),
    #[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
    #[error("market.browserCaptureUnsupported")]
    CaptureUnsupported,
}
pub(super) type Result<T> = std::result::Result<T, Error>;
const LABEL_PREFIX: &str = "conversation-browser-";

pub(super) fn hide_all(app: &AppHandle) {
    for (label, view) in app.webviews() {
        if label.starts_with(LABEL_PREFIX) {
            if let Err(error) = park(&view) {
                eprintln!("Browser preview hide failed: {error}");
            }
        }
    }
}

/// Keep remote previews rendering outside the host's visible bounds. WebView2 suspends screenshots
/// when IsVisible is false; parking retains the same page without covering another application view.
fn park(view: &Webview) -> Result<()> {
    view.set_bounds(tauri::Rect {
        position: tauri::LogicalPosition::new(-32_768.0, 0.0).into(),
        size: tauri::LogicalSize::new(1000.0, 700.0).into(),
    })
    .map_err(|_| Error::Unavailable)?;
    view.show().map_err(|_| Error::Unavailable)
}

fn url(app: &AppHandle, value: &str) -> Result<url::Url> {
    let parsed = url::Url::parse(value).map_err(|_| Error::Invalid)?;
    let origin = app.config().build.dev_url.as_ref().map(|url| url.origin());
    if value.len() > super::MAX_BROWSER_URL_BYTES || !super::allowed_url(&parsed, origin.as_ref()) {
        return Err(Error::Invalid);
    }
    Ok(parsed)
}

fn view(app: &AppHandle, id: &str) -> Result<Webview> {
    app.get_webview(&format!("{LABEL_PREFIX}{id}"))
        .ok_or(Error::Missing)
}

/// All native work is scheduled off the UI thread; each tab has an independent operation lock.
pub(crate) async fn execute(app: AppHandle, request: Request) -> Result<Value> {
    request.validate()?;
    if let Action::UserAgents { selected, cached } = request.action {
        return super::user_agents::execute(app, selected, cached)
            .await
            .map_err(|_| Error::Unavailable);
    }
    if let Action::Extensions { request } = request.action {
        return super::extensions::execute(app, request)
            .await
            .map_err(Error::Extensions);
    }
    let state = app.state::<State>();
    if matches!(request.action, Action::List) {
        return state.list(&request.thread_id);
    }
    if let Action::Open {
        url,
        request_id,
        destination,
    } = &request.action
    {
        return registry::open_at(
            &app,
            &request.thread_id,
            registry::OpenOptions {
                address: url,
                request: request_id,
                destination: *destination,
            },
        )
        .await;
    }
    let id = request.tab_id.as_deref().ok_or(Error::Invalid)?;
    if let Action::Reference { request: message } = request.action {
        return references::receive(&request.thread_id, id, message);
    }
    if let Action::Navigate { url: address } = &request.action {
        url(&app, address)?;
    }
    if let Some(result) = references::execute(&app, &request.thread_id, id, &request.action).await?
    {
        return Ok(result);
    }
    let operation = state.get(&request.thread_id, id)?.operation;
    let _operation = operation.lock().await;
    let tab = state.get(&request.thread_id, id)?;
    if matches!(request.action, Action::Close) {
        close(&app, &tab).await?;
        return Ok(
            json!({"tabId":id,"threadId":tab.thread_id,"result":{"closed":true,"tabId":id}}),
        );
    }
    let browser = match view(&app, id) {
        Ok(browser) => browser,
        Err(Error::Missing) => {
            // A lost renderer must not continue using a slot in the host's tab limit.
            forget(&app, id)?;
            return Err(Error::Missing);
        }
        Err(error) => return Err(error),
    };
    let value = match request.action {
        Action::Stop => {
            tauri::async_runtime::spawn_blocking(move || {
                super::platform::stop(&browser).map_err(|_| Error::Unavailable)?;
                super::lifecycle::notify_loading(&browser, false);
                Ok::<_, Error>(())
            })
            .await
            .map_err(|_| Error::Unavailable)??;
            json!({"stopped":true,"loading":false})
        }
        Action::Screenshot => {
            let mut image = screenshot::capture(browser.clone()).await?;
            let address = tauri::async_runtime::spawn_blocking(move || browser.url())
                .await
                .map_err(|_| Error::Unavailable)?
                .map_err(|_| Error::Unavailable)?;
            image["url"] = json!(address.as_str());
            let current = state.get(&tab.thread_id, &tab.id)?;
            image["loading"] = json!(current.loading);
            if current.url == address.as_str() {
                image["title"] = json!(current.title);
                image["icons"] = json!(current.icons);
            }
            image
        }
        Action::Navigate { url: address } => {
            let address = url(&app, &address)?;
            let (handle, id) = (app.clone(), tab.id.clone());
            tauri::async_runtime::spawn_blocking(move || registry::navigate(&handle, &id, address))
                .await
                .map_err(|_| Error::Unavailable)??;
            json!({"tabId":tab.id,"navigating":true})
        }
        Action::Reload => {
            let owner = app.get_webview("main").ok_or(Error::Unavailable)?;
            let address = url(&app, &tab.url)?;
            let mapping =
                super::mappings::lookup(&owner, &address).map_err(|_| Error::Unavailable)?;
            if super::mappings::matches(&owner, browser.label(), mapping.as_ref(), false)
                .map_err(|_| Error::Unavailable)?
            {
                browser.reload().map_err(|_| Error::Unavailable)?;
                json!({"dispatched":true})
            } else {
                let (handle, id) = (app.clone(), tab.id.clone());
                tauri::async_runtime::spawn_blocking(move || {
                    registry::navigate(&handle, &id, address)
                })
                .await
                .map_err(|_| Error::Unavailable)??;
                json!({"tabId":tab.id,"navigating":true})
            }
        }
        action => page::execute(&browser, &action).await?,
    };
    Ok(json!({"tabId":tab.id,"threadId":tab.thread_id,"result":value}))
}

/// The caller holds the tab's operation lock through native closure and registry cleanup.
async fn close(app: &AppHandle, tab: &registry::Tab) -> Result<()> {
    if let Some(browser) = app.get_webview(&format!("{LABEL_PREFIX}{}", tab.id)) {
        tauri::async_runtime::spawn_blocking(move || browser.close())
            .await
            .map_err(|_| Error::Unavailable)?
            .map_err(|_| Error::Unavailable)?;
    }
    forget(app, &tab.id)?;
    crate::codex_gui::web::publish(
        app,
        "codex-gui-event",
        json!({"method":"browser/closed", "params":{"threadId":tab.thread_id,"tabId":tab.id}}),
    );
    Ok(())
}

fn forget(app: &AppHandle, id: &str) -> Result<()> {
    if let Some(owner) = app.get_webview("main") {
        super::mappings::remember(&owner, &format!("{LABEL_PREFIX}{id}"), None, false)
            .map_err(|_| Error::Unavailable)?;
    }
    app.state::<State>().remove(app, id)
}

#[tauri::command]
pub(crate) async fn codex_gui_browser(
    app: AppHandle,
    request: Request,
) -> std::result::Result<Value, String> {
    execute(app, request)
        .await
        .map_err(|error| error.to_string())
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Placement {
    thread_id: String,
    tab_id: String,
    bounds: super::Bounds,
    visible: bool,
}

#[tauri::command]
pub(crate) async fn codex_gui_browser_place(
    webview: Webview,
    request: Placement,
) -> std::result::Result<(), String> {
    if webview.label() != "main" {
        return Err(Error::Invalid.to_string());
    }
    tauri::async_runtime::spawn_blocking(move || place(&webview, request))
        .await
        .map_err(|_| Error::Unavailable.to_string())?
        .map_err(|error| error.to_string())
}

fn place(owner: &Webview, request: Placement) -> Result<()> {
    let app = owner.app_handle();
    app.state::<State>()
        .get(&request.thread_id, &request.tab_id)?;
    let browser = view(app, &request.tab_id)?;
    if !request.visible {
        return park(&browser);
    }
    if !super::valid_bounds(request.bounds) {
        return Err(Error::Invalid);
    }
    let bounds = request.bounds;
    browser
        .set_bounds(tauri::Rect {
            position: tauri::LogicalPosition::new(bounds.x, bounds.y).into(),
            size: tauri::LogicalSize::new(bounds.width, bounds.height).into(),
        })
        .map_err(|_| Error::Unavailable)?;
    browser.show().map_err(|_| Error::Unavailable)
}

fn opened(app: &AppHandle, thread_id: &str, tab: &registry::Tab) {
    let event = json!({"method":"browser/opened", "params":{"threadId":thread_id,"tab":tab}});
    crate::codex_gui::web::publish(app, "codex-gui-event", event);
}
