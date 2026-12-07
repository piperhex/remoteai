//! Browser-wide preference for the host that owns the website WebView.
mod catalog;
#[cfg(not(windows))]
mod webkit;

use super::{BrowserError, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Manager, Webview};

const CHROME: &str = "chrome";
const SYSTEM: &str = "system";

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
struct Profile {
    id: String,
    name: String,
    desktop: String,
    mobile: String,
}

impl Profile {
    fn valid(&self) -> bool {
        uuid::Uuid::parse_str(&self.id).is_ok_and(|id| id.to_string() == self.id)
            && !self.name.trim().is_empty()
            && self.name.chars().count() <= 80
            && [&self.desktop, &self.mobile].iter().all(|header| {
                !header.is_empty()
                    && header.len() <= 1024
                    && header.trim() == header.as_str()
                    && header.bytes().all(|b| (32..=126).contains(&b))
            })
    }
}

#[derive(Clone, PartialEq)]
pub(super) enum Identity {
    Chrome,
    System,
    Custom { desktop: String, mobile: String },
}

pub(super) fn identity(app: &AppHandle) -> Result<Identity> {
    catalog::load(app).map(|(_, cache)| cache.identity())
}

pub(super) fn configure_new(view: &Webview) -> Result<()> {
    if identity(view.app_handle())? == Identity::System {
        return Ok(());
    }
    apply(view)
}

fn apply(view: &Webview) -> Result<()> {
    #[cfg(windows)]
    return super::inspector::windows::refresh_identity(view);
    #[cfg(not(windows))]
    webkit::apply(view, identity(view.app_handle())?)
}

fn apply_to_tabs(app: &AppHandle) -> Result<()> {
    let mut result = Ok(());
    for (label, view) in app.webviews() {
        if ["provider-browser-", "conversation-browser-"]
            .iter()
            .any(|prefix| {
                label
                    .strip_prefix(prefix)
                    .is_some_and(|id| uuid::Uuid::parse_str(id).is_ok())
            })
            && apply(&view).is_err()
            && app.get_webview(&label).is_some()
        {
            result = Err(BrowserError::Unavailable);
        }
    }
    result
}

pub(super) async fn execute(
    app: AppHandle,
    selected: Option<String>,
    cached: bool,
) -> Result<Value> {
    static SETTINGS: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let _guard = SETTINGS.lock().await;
    tauri::async_runtime::spawn_blocking(move || update(&app, selected.as_deref(), cached))
        .await
        .map_err(|_| BrowserError::Unavailable)?
}

fn update(app: &AppHandle, selected: Option<&str>, cached: bool) -> Result<Value> {
    let (path, mut cache) = catalog::load(app)?;
    let previous = cache.clone();
    let offline = match selected {
        Some(id) => {
            cache.select(id)?;
            false
        }
        None if cached => return Ok(reply(&cache, false)),
        None => !cache.refresh(),
    };
    let save = |value: &catalog::Cache| {
        crate::storage::write_json_atomic(&path, &json!(value))
            .map_err(|_| BrowserError::Unavailable)
    };
    if !offline {
        save(&cache)?;
    }
    if (previous.identity() != cache.identity() || selected.is_some())
        && apply_to_tabs(app).is_err()
    {
        save(&previous)?;
        apply_to_tabs(app)?;
        return Err(BrowserError::Unavailable);
    }
    if cache != previous {
        crate::codex_gui::web::publish(
            app,
            "codex-gui-event",
            json!({"method":"browser/profileChanged","params":{}}),
        );
    }
    Ok(reply(&cache, offline))
}

fn reply(cache: &catalog::Cache, offline: bool) -> Value {
    let profiles: Vec<_> = cache
        .profiles
        .iter()
        .map(|p| json!({"id":p.id,"name":p.name}))
        .collect();
    json!({"userAgents":{"selected":cache.selected,"offline":offline,"profiles":profiles}})
}
