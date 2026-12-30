//! Unprivileged browser tabs hosted inside the Provider list window.
pub(crate) mod annotation;
pub(crate) mod assistant;
pub(crate) mod automation;
#[cfg(windows)]
mod background_capture;
#[cfg(windows)]
mod certificates;
pub(crate) mod data;
#[cfg(windows)]
mod data_windows;
pub(crate) mod downloads;
pub(crate) mod extensions;
pub(crate) mod inspector;
mod lifecycle;
pub(crate) mod mappings;
pub(crate) mod media;
pub(crate) mod overlays;
mod password_focus;
pub(crate) mod passwords;
mod platform;
pub(crate) mod preview;
pub(crate) mod tab_memory;
pub(crate) mod tab_windows;
pub(crate) mod user_agents;
pub(crate) mod vault_key;
pub(crate) mod zoom;
pub(crate) use lifecycle::handle_page_load;
#[cfg(all(test, windows))]
mod data_smoke;
#[cfg(all(test, windows))]
mod smoke;

use serde::Deserialize;
use std::collections::BTreeMap;
use tauri::{Emitter, LogicalPosition, LogicalSize, Manager, Webview, WebviewUrl};

#[derive(Debug, thiserror::Error)]
enum BrowserError {
    #[error("market.browserFailed")]
    Unavailable,
    #[error("market.invalid")]
    Invalid,
    #[cfg(not(windows))]
    #[error("market.browserHeadersUnsupported")]
    HeadersUnsupported,
}
type Result<T> = std::result::Result<T, BrowserError>;
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum TabKind {
    Provider,
    Conversation,
}

impl TabKind {
    fn child(&self, owner: &Webview, id: uuid::Uuid) -> Result<Webview> {
        if owner.label() != "main" {
            return Err(BrowserError::Invalid);
        }
        let prefix = match self {
            Self::Provider => LABEL_PREFIX,
            Self::Conversation => automation::LABEL_PREFIX,
        };
        let view = owner
            .app_handle()
            .get_webview(&format!("{prefix}{id}"))
            .ok_or(BrowserError::Unavailable)?;
        #[cfg(windows)]
        if downloads::windows::owner::dismissed(&view) {
            return Err(BrowserError::Unavailable);
        }
        Ok(view)
    }
}

const LABEL_PREFIX: &str = "provider-browser-";
const MAX_BROWSER_URL_BYTES: usize = 20 * 1024;
const MAX_PREVIEW_EXTENT: f64 = 32_768.0;

#[cfg_attr(target_os = "macos", repr(C))]
#[derive(Clone, Copy, Deserialize)]
pub(crate) struct Bounds {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct BrowserRequest {
    id: String,
    window_id: Option<uuid::Uuid>,
    url: String,
    #[serde(default)]
    incognito: bool,
    header_origin: String,
    headers: BTreeMap<String, String>,
    bounds: Bounds,
    visible: bool,
    #[serde(default)]
    suspend_media: bool,
    navigate: bool,
}

fn label(owner: &Webview, id: &str) -> Result<String> {
    if owner.label() != "main" {
        return Err(BrowserError::Invalid);
    }
    let id = uuid::Uuid::parse_str(id).map_err(|_| BrowserError::Invalid)?;
    Ok(format!("{LABEL_PREFIX}{id}"))
}

pub(crate) fn allowed_url(url: &url::Url, dev_origin: Option<&url::Origin>) -> bool {
    matches!(url.scheme(), "http" | "https")
        && url
            .host_str()
            .is_some_and(|host| !matches!(host, "tauri.localhost" | "ipc.localhost"))
        && url.username().is_empty()
        && url.password().is_none()
        && dev_origin != Some(&url.origin())
}

fn validate_request(owner: &Webview, request: &BrowserRequest) -> Result<url::Url> {
    let url = url::Url::parse(&request.url).map_err(|_| BrowserError::Invalid)?;
    let dev_origin = owner
        .config()
        .build
        .dev_url
        .as_ref()
        .map(|url| url.origin());
    if (url.as_str() != "about:blank" && !allowed_url(&url, dev_origin.as_ref()))
        || request.url.len() > MAX_BROWSER_URL_BYTES
    {
        return Err(BrowserError::Invalid);
    }
    crate::models::market_page::validate_page_headers(&request.headers)
        .map_err(|_| BrowserError::Invalid)?;
    if !request.headers.is_empty() {
        let origin = url::Url::parse(&request.header_origin).map_err(|_| BrowserError::Invalid)?;
        if !allowed_url(&origin, dev_origin.as_ref())
            || origin.origin().ascii_serialization() != request.header_origin
        {
            return Err(BrowserError::Invalid);
        }
    }
    Ok(url)
}

fn valid_bounds(bounds: Bounds) -> bool {
    [bounds.x, bounds.y, bounds.width, bounds.height]
        .iter()
        .all(|v| v.is_finite() && *v <= MAX_PREVIEW_EXTENT)
        && bounds.x >= 0.0
        && bounds.y >= 0.0
        && bounds.width > 0.0
        && bounds.height > 0.0
}

fn browser_builder(
    owner: &Webview,
    label: &str,
    incognito: bool,
) -> Result<tauri::webview::WebviewBuilder<tauri::Wry>> {
    let app = owner.app_handle().clone();
    let event = label.to_string();
    let dev_origin = owner
        .config()
        .build
        .dev_url
        .as_ref()
        .map(|url| url.origin());
    // Start blank so header interception is installed before the first network request.
    let blank = url::Url::parse("about:blank").map_err(|_| BrowserError::Unavailable)?;
    let builder = crate::webview_windows::child_builder(
        owner.app_handle(),
        label,
        WebviewUrl::External(blank),
    )
    .disable_tauri_bridge()
    // Let the website receive external files through DOM drag events (including in-page dialogs).
    .disable_drag_drop_handler()
    .data_directory(
        owner
            .app_handle()
            .path()
            .app_data_dir()
            .map_err(|_| BrowserError::Unavailable)?
            .join(if incognito {
                "browser-private"
            } else {
                "browser-profile"
            }),
    )
    // WebView2 shares autofill across the profile. Extension windows using it must opt out too,
    // otherwise its saved-email popup covers the application's account chooser.
    .general_autofill_enabled(false)
    .incognito(incognito)
    .browser_extensions_enabled(!incognito)
    .initialization_script(include_str!("links.js"))
    .initialization_script(include_str!("overlays/dismiss.js"))
    .initialization_script_for_all_frames(include_str!("zoom_wheel.js"))
    .initialization_script_for_all_frames(include_str!("media/pause.js"))
    .on_document_title_changed(lifecycle::title_changed)
    .on_navigation(move |url| {
        #[cfg(not(windows))]
        if zoom::handle_wheel(&app, &event, url) {
            return false;
        }
        let allowed = allowed_url(url, dev_origin.as_ref());
        if allowed {
            if let Err(error) = app.emit_to(
                "main",
                &event,
                serde_json::json!({"url":url.as_str(),"loading":true}),
            ) {
                eprintln!("Provider browser navigation notification failed: {error}");
            }
        }
        let downloadable_blob = url.scheme() == "blob"
            && url::Url::parse(url.path())
                .is_ok_and(|source| allowed_url(&source, dev_origin.as_ref()));
        allowed || downloadable_blob || url.as_str() == "about:blank"
    });
    let builder = if incognito {
        builder
    } else {
        builder.initialization_script(passwords::initialization())
    };
    #[cfg(not(windows))]
    let builder = builder.on_download(|_, _| false);
    #[cfg(all(test, windows))]
    let builder = if matches!(
        owner.config().identifier.as_str(),
        "dev.codex.switch.browser-data-smoke" | "dev.codex.switch.browser-certificate-smoke"
    ) {
        let args = owner
            .config()
            .app
            .windows
            .iter()
            .find(|window| window.label == "main")
            .and_then(|window| window.additional_browser_args.as_deref())
            .unwrap_or_default();
        builder.additional_browser_args(&args.replace(
            "--remote-debugging-port=9355",
            "--remote-debugging-port=9356",
        ))
    } else {
        builder
    };
    // Windows attaches the configured child to the original WebView2 window request.
    #[cfg(not(windows))]
    let builder = popup_handler(owner, label, builder);
    user_agents::environment::builder(owner, builder, incognito)
}

#[cfg(not(windows))]
fn popup_handler(
    owner: &Webview,
    label: &str,
    builder: tauri::webview::WebviewBuilder<tauri::Wry>,
) -> tauri::webview::WebviewBuilder<tauri::Wry> {
    let app = owner.app_handle().clone();
    let event = label.to_string();
    let dev_origin = owner
        .config()
        .build
        .dev_url
        .as_ref()
        .map(|url| url.origin());
    builder.on_new_window(move |url, _| {
        if allowed_url(&url, dev_origin.as_ref()) {
            if let Err(error) = app.emit_to(
                "main",
                &event,
                serde_json::json!({"url":url.as_str(), "popup":true}),
            ) {
                eprintln!("Provider browser tab notification failed: {error}");
            }
        }
        tauri::webview::NewWindowResponse::Deny
    })
}

fn create(
    owner: &Webview,
    request: &BrowserRequest,
    label: &str,
    mapping: Option<&mappings::BrowserMapping>,
) -> Result<(Webview, bool)> {
    let builder = browser_builder(owner, label, request.incognito)?;
    let builder = match mapping {
        Some(route) => route.builder(owner, builder, request.incognito)?,
        None => builder,
    };
    #[cfg(windows)]
    let (builder, popup) = platform::popups::prepare(
        owner,
        label,
        builder,
        platform::popups::Profile {
            mapping: mapping.cloned(),
            private: request.incognito,
        },
    )?;
    let bounds = request.bounds;
    let view = tab_windows::destination(owner, request.window_id)?
        .add_child(
            builder,
            LogicalPosition::new(bounds.x, bounds.y),
            LogicalSize::new(bounds.width, bounds.height),
        )
        .map_err(|_| BrowserError::Unavailable)?;
    let configured = platform::configure(
        &view,
        (&request.header_origin, &request.headers),
        mapping,
        request.incognito,
    )
    .and_then(|()| {
        mappings::remember(owner, label, mapping, request.incognito)?;
        media::set_suspended(&view, request.suspend_media);
        #[cfg(windows)]
        if let Some(popup) = popup {
            popup.attach(&view)?;
            return Ok(true);
        }
        Ok(false)
    });
    let attached = match configured {
        Ok(attached) => attached,
        Err(error) => {
            if let Err(close_error) = media::close(&view) {
                eprintln!("Provider browser cleanup failed: {close_error}");
            }
            return Err(error);
        }
    };
    Ok((view, attached))
}

fn sync(owner: &Webview, request: BrowserRequest) -> Result<()> {
    let label = label(owner, &request.id)?;
    let existing = owner.app_handle().get_webview(&label);
    if !request.visible {
        if let Some(view) = existing {
            if request.suspend_media {
                media::set_suspended(&view, true);
            }
            #[cfg(windows)]
            background_capture::place(&view, None)?;
            #[cfg(not(windows))]
            view.hide().map_err(|_| BrowserError::Unavailable)?;
        }
        return Ok(());
    }
    let url = validate_request(owner, &request)?;
    if !valid_bounds(request.bounds) {
        return Err(BrowserError::Invalid);
    }
    let mapping = mappings::lookup(owner, &url)?;
    let mut existing = existing;
    #[cfg(windows)]
    let replace = existing.as_ref().is_some_and(|view| {
        !downloads::windows::owner::can_show(view, &request, mapping.is_some())
    });
    #[cfg(not(windows))]
    let replace = false;
    if replace
        || ((request.navigate || mapping.is_some())
            && !mappings::matches(owner, &label, mapping.as_ref(), request.incognito)?)
    {
        if let Some(view) = existing.take() {
            media::close(&view).map_err(|_| BrowserError::Unavailable)?;
        }
    }
    let created = existing.is_none();
    let (view, attached) = match existing {
        Some(view) => {
            // A first navigation can still be creating the child when the tab changes windows.
            let target = tab_windows::destination(owner, request.window_id)?;
            tab_windows::move_to(&view, &target)?;
            (view, false)
        }
        None => create(owner, &request, &label, mapping.as_ref())?,
    };
    if !attached && (created || request.navigate) {
        view.navigate(url).map_err(|_| BrowserError::Unavailable)?;
    }
    if !created {
        media::set_suspended(&view, false);
    }
    #[cfg(windows)]
    {
        let bounds = request.bounds;
        let rect = tauri::Rect {
            position: LogicalPosition::new(bounds.x, bounds.y).into(),
            size: LogicalSize::new(bounds.width, bounds.height).into(),
        };
        background_capture::place(&view, Some(rect))
    }
    #[cfg(not(windows))]
    {
        platform::set_content_bounds(&view, request.bounds)
            .map_err(|_| BrowserError::Unavailable)?;
        view.show().map_err(|_| BrowserError::Unavailable)
    }
}

/// Native creation and synchronization run off the Windows UI thread.
#[tauri::command]
pub(crate) async fn provider_browser_sync(
    webview: Webview,
    request: BrowserRequest,
) -> std::result::Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || sync(&webview, request))
        .await
        .map_err(|_| BrowserError::Unavailable.to_string())?
        .map_err(|error| error.to_string())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Action {
    Back,
    Forward,
    Reload,
    Stop,
}

#[tauri::command]
pub(crate) async fn provider_browser_action(
    webview: Webview,
    id: String,
    action: Action,
) -> std::result::Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let id = uuid::Uuid::parse_str(&id).map_err(|_| BrowserError::Invalid)?;
        let view = TabKind::Provider.child(&webview, id)?;
        if matches!(action, Action::Stop) {
            platform::stop(&view)?;
            lifecycle::notify_loading(&view, false);
            return Ok(());
        }
        let script = match action {
            Action::Back => "history.back()",
            Action::Forward => "history.forward()",
            Action::Reload => "location.reload()",
            Action::Stop => return Err(BrowserError::Invalid),
        };
        view.eval(script).map_err(|_| BrowserError::Unavailable)
    })
    .await
    .map_err(|_| BrowserError::Unavailable.to_string())?
    .map_err(|error| error.to_string())
}

#[tauri::command]
pub(crate) async fn provider_browser_close(
    webview: Webview,
    id: String,
) -> std::result::Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let label = label(&webview, &id)?;
        if let Some(view) = webview.app_handle().get_webview(&label) {
            media::dismiss(&view).map_err(|_| BrowserError::Unavailable)?;
        }
        mappings::remember(&webview, &label, None, false)?;
        Ok::<_, BrowserError>(())
    })
    .await
    .map_err(|_| BrowserError::Unavailable.to_string())?
    .map_err(|error| error.to_string())
}
