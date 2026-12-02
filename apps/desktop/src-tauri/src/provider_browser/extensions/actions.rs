//! Read an extension's Chromium action for the WebView that owns the selected browser tab.
use super::{manifest, options, Catalog, Error, Record, Result};
use crate::provider_browser::{automation::devtools, TabKind};
use serde_json::{json, Value};
use std::{path::Path, time::Duration};
use tauri::{AppHandle, Manager, Webview};
use url::Url;

const READER: &str = "browser-action-reader";
const POPUP_CONTEXT: &str = include_str!("popup_context.js");

pub(super) fn invalidate(app: &AppHandle) -> Result<()> {
    if let Some(view) = app.get_webview(READER) {
        view.close().map_err(|_| Error::Engine)?;
    }
    Ok(())
}

fn source_window(app: &AppHandle, id: &str) -> Option<i64> {
    let owner = app.get_webview("main")?;
    let uuid = uuid::Uuid::parse_str(id).ok()?;
    let view = [TabKind::Provider, TabKind::Conversation]
        .iter()
        .find_map(|kind| kind.child(&owner, uuid).ok())?;
    let window = tauri::async_runtime::block_on(devtools::call(
        &view,
        "Browser.getWindowForTarget",
        json!({}),
    ))
    .ok()?;
    window["windowId"].as_i64().filter(|id| *id >= 0)
}

pub(super) fn popup_context(
    app: &AppHandle,
    tab: Option<&str>,
    record: &Record,
    requested: &Url,
) -> Result<String> {
    let source = tab.and_then(|id| source_window(app, id));
    let live = source
        .map(|window| reported_popup(app, record, window))
        .transpose()?
        .flatten();
    let selected = live.or_else(|| {
        record
            .manifest
            .popup
            .as_ref()
            .map(|path| format!("chrome-extension://{}/{path}", record.id))
    });
    if selected
        .as_deref()
        .and_then(|value| Url::parse(value).ok())
        .as_ref()
        != Some(requested)
    {
        return Err(Error::Invalid);
    }
    // An internal/new tab has no engine WebView. A current-tab query must then yield no website.
    let arguments = json!([record.id, source]);
    Ok(format!("({POPUP_CONTEXT})(...{arguments})"))
}

fn manifest_url(url: &Url) -> bool {
    url.scheme() == "chrome-extension"
        && url.path() == "/manifest.json"
        && url.username().is_empty()
        && url.password().is_none()
        && url.port().is_none()
        && url.query().is_none()
        && url.fragment().is_none()
}

fn reader(app: &AppHandle, url: &Url) -> Result<Webview> {
    if let Some(view) = app.get_webview(READER) {
        if view.url().map_err(|_| Error::Engine)? != *url {
            view.navigate(url.clone()).map_err(|_| Error::Engine)?;
        }
        return Ok(view);
    }
    let owner = app.get_webview("main").ok_or(Error::Engine)?;
    let builder = crate::webview_windows::child_builder(
        app,
        READER,
        tauri::WebviewUrl::External(url.clone()),
    )
    .disable_tauri_bridge()
    .browser_extensions_enabled(true)
    .general_autofill_enabled(false)
    .data_directory(
        app.path()
            .app_data_dir()
            .map_err(|_| Error::Storage)?
            .join("browser-profile"),
    )
    .on_navigation(manifest_url)
    .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny)
    .on_download(|_, _| false);
    let view = owner
        .window()
        .add_child(
            builder,
            tauri::LogicalPosition::new(-32768.0, 0.0),
            tauri::LogicalSize::new(1.0, 1.0),
        )
        .map_err(|_| Error::Engine)?;
    view.hide().map_err(|_| Error::Engine)?;
    Ok(view)
}

async fn current_popup(view: &Webview, extension: &str, window: i64) -> Option<String> {
    // Chromium answers with the permissions of the selected extension. Each WebView2 controller
    // has its own Chromium window ID, including when two tabs show exactly the same URL.
    let expression = format!(
        r#"(async () => {{
        if (globalThis.chrome?.runtime?.id !== {}) return null;
        const [source] = await chrome.tabs.query({{active:true,windowId:{window}}});
        const action = chrome.action || chrome.browserAction;
        return source && action ? await action.getPopup({{tabId:source.id}}) : null;
    }})()"#,
        json!(extension)
    );
    for _ in 0..10 {
        let response = devtools::call(
            view,
            "Runtime.evaluate",
            json!({
                "expression": expression, "awaitPromise":true, "returnByValue":true
            }),
        )
        .await
        .ok()?;
        if let Some(value) = response["result"]["value"].as_str() {
            return Some(value.to_owned());
        }
        if response.get("exceptionDetails").is_some() {
            return None;
        }
        tokio::time::sleep(Duration::from_millis(30)).await;
    }
    None
}

fn is_react_devtools(record: &Record) -> bool {
    record.manifest.name == "React Developer Tools"
        && record.manifest.popup.as_deref() == Some("popups/disabled.html")
}

fn react_icon(package: &Path, popup: &Url) -> Option<String> {
    // React DevTools publishes matching icon/popup variants. chrome.action exposes getPopup
    // but has no getIcon. Use the build type actually selected by its worker for this tab.
    let variant = popup
        .path()
        .strip_prefix("/popups/")?
        .strip_suffix(".html")?;
    if !matches!(
        variant,
        "production"
            | "development"
            | "deadcode"
            | "disabled"
            | "outdated"
            | "unminified"
            | "restricted"
    ) {
        return None;
    }
    manifest::icon(package, &format!("icons/32-{variant}.png")).ok()
}

fn reported_popup(app: &AppHandle, record: &Record, window: i64) -> Result<Option<String>> {
    let manifest = Url::parse(&format!("chrome-extension://{}/manifest.json", record.id))
        .map_err(|_| Error::Invalid)?;
    let reader = reader(app, &manifest)?;
    Ok(tauri::async_runtime::block_on(current_popup(
        &reader, &record.id, window,
    )))
}

fn update(app: &AppHandle, record: &Record, window: i64, entry: &mut Value) -> Result<()> {
    let Some(address) = reported_popup(app, record, window)? else {
        return Ok(());
    };
    if address.is_empty() {
        entry["popup"] = json!(false);
        entry["popupUrl"] = Value::Null;
        return Ok(());
    }
    let package = super::root(app)?.join(&record.directory);
    let Ok(popup) = Url::parse(&address) else {
        return Ok(());
    };
    if options::package_page(&package, &record.id, &popup).is_err() {
        return Ok(());
    }
    entry["popup"] = json!(true);
    entry["popupUrl"] = json!(popup);
    if let Some(icon) = is_react_devtools(record)
        .then(|| react_icon(&package, &popup))
        .flatten()
    {
        entry["icon"] = json!(icon);
    }
    Ok(())
}

pub(super) fn resolve(
    app: &AppHandle,
    catalog: &Catalog,
    entries: &mut [Value],
    tab: &str,
    selected: Option<&str>,
) -> Result<()> {
    let Some(window) = source_window(app, tab) else {
        return Ok(());
    };
    for entry in entries.iter_mut().filter(|e| e["enabled"] == true) {
        let Some(record) = catalog.entries.iter().find(|r| entry["id"] == r.id) else {
            continue;
        };
        if selected == Some(&record.id) || is_react_devtools(record) {
            update(app, record, window, entry)?;
        }
    }
    Ok(())
}
