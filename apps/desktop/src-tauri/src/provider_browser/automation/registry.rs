use super::{Error, Result, LABEL_PREFIX};
use serde::Serialize;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::Instant,
};
use tauri::{AppHandle, Listener, Manager};

pub(super) const MAX_TABS: usize = 32;
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Tab {
    pub id: String,
    pub thread_id: String,
    pub url: String,
    pub title: String,
    pub destination: crate::provider_browser::assistant::Target,
    pub loading: bool,
    pub icons: Vec<String>,
    #[serde(skip)]
    pub request_id: String,
    #[serde(skip)]
    initial_url: String,
    #[serde(skip)]
    listener: tauri::EventId,
    #[serde(skip)]
    created_at: Instant,
    #[serde(skip)]
    pub operation: Arc<tokio::sync::Mutex<()>>,
}

#[derive(Default)]
pub(crate) struct State {
    tabs: Mutex<HashMap<String, Tab>>,
    creation: tokio::sync::Mutex<()>,
}

impl State {
    pub(super) fn loading(&self, id: &str, loading: bool) -> Result<()> {
        if let Some(tab) = self
            .tabs
            .lock()
            .map_err(|_| Error::Unavailable)?
            .get_mut(id)
        {
            tab.loading = loading;
        }
        Ok(())
    }
    pub(super) fn get(&self, thread: &str, id: &str) -> Result<Tab> {
        self.find(thread, id)?.ok_or(Error::Missing)
    }
    pub(super) fn find(&self, thread: &str, id: &str) -> Result<Option<Tab>> {
        let tabs = self.tabs.lock().map_err(|_| Error::Unavailable)?;
        match tabs.get(id) {
            Some(tab) if tab.thread_id != thread => Err(Error::Missing),
            tab => Ok(tab.cloned()),
        }
    }
    pub(super) fn list(&self, thread: &str) -> Result<Value> {
        let mut tabs: Vec<Tab> = self
            .tabs
            .lock()
            .map_err(|_| Error::Unavailable)?
            .values()
            .filter(|tab| tab.thread_id == thread)
            .cloned()
            .collect();
        tabs.sort_by_key(|tab| tab.created_at);
        Ok(json!({"tabs":tabs}))
    }
    pub(super) fn remove(&self, app: &AppHandle, id: &str) -> Result<()> {
        let tab = self.tabs.lock().map_err(|_| Error::Unavailable)?.remove(id);
        if let Some(tab) = tab {
            app.unlisten(tab.listener);
        }
        Ok(())
    }
    pub(super) fn navigated(&self, id: &str, address: String) -> Result<()> {
        if let Some(tab) = self
            .tabs
            .lock()
            .map_err(|_| Error::Unavailable)?
            .get_mut(id)
        {
            if tab.url != address {
                tab.icons.clear();
                tab.title.clear();
                tab.url = address;
            }
        }
        Ok(())
    }

    pub(super) fn title(&self, id: &str, address: &str, title: &str) -> Result<bool> {
        let mut tabs = self.tabs.lock().map_err(|_| Error::Unavailable)?;
        let Some(tab) = tabs.get_mut(id) else {
            return Ok(false);
        };
        if tab.url != address || tab.title == title {
            return Ok(false);
        }
        tab.title = title.to_owned();
        Ok(true)
    }

    pub(super) fn icons(&self, id: &str, address: &str, icons: Vec<String>) -> Result<()> {
        if let Some(tab) = self
            .tabs
            .lock()
            .map_err(|_| Error::Unavailable)?
            .get_mut(id)
        {
            if tab.url == address {
                tab.icons = icons;
            }
        }
        Ok(())
    }
}

pub(super) struct OpenOptions<'a> {
    pub address: &'a str,
    pub request: &'a str,
    pub popup_id: Option<uuid::Uuid>,
    pub destination: Option<crate::provider_browser::assistant::Target>,
}

pub(super) async fn open_at(
    app: &AppHandle,
    thread: &str,
    options: OpenOptions<'_>,
) -> Result<Value> {
    use crate::provider_browser::assistant::{self, Target};
    let OpenOptions {
        address,
        request,
        destination,
        popup_id,
    } = options;
    if destination == Some(Target::Chrome) {
        return Err(Error::Invalid);
    }
    let url = if popup_id.is_some() && address == "about:blank" {
        url::Url::parse(address).map_err(|_| Error::Invalid)?
    } else {
        super::url(app, address)?
    };
    let state = app.state::<State>();
    let _creation = state.creation.lock().await;
    if let Some(tab) = existing(&state, thread, request)? {
        if tab.initial_url != address || destination.is_some_and(|value| value != tab.destination) {
            return Err(Error::Invalid);
        }
        super::opened(app, thread, &tab);
        return Ok(json!({"tab":tab,"reused":true}));
    }
    let id = popup_id.unwrap_or_else(uuid::Uuid::new_v4).to_string();
    let destination = match destination {
        Some(value) => value,
        None => tauri::async_runtime::spawn_blocking(assistant::load)
            .await
            .map_err(|_| Error::Unavailable)??
            .builtin(),
    };
    let tab = Tab {
        listener: super::events::listen(app, thread, &id),
        id,
        thread_id: thread.into(),
        url: address.into(),
        title: url.host_str().unwrap_or_default().into(),
        destination,
        loading: true,
        icons: Vec::new(),
        request_id: request.into(),
        initial_url: address.into(),
        created_at: Instant::now(),
        operation: Arc::new(tokio::sync::Mutex::new(())),
    };
    state
        .tabs
        .lock()
        .map_err(|_| Error::Unavailable)?
        .insert(tab.id.clone(), tab.clone());
    let (handle, id) = (app.clone(), tab.id.clone());
    let created = tauri::async_runtime::spawn_blocking(move || create(&handle, &id, url, false))
        .await
        .map_err(|_| Error::Unavailable)
        .and_then(|result| result);
    if let Err(error) = created {
        state.remove(app, &tab.id)?;
        return Err(error);
    }
    let tab = state.get(thread, &tab.id)?;
    super::opened(app, thread, &tab);
    Ok(json!({"tab":tab}))
}

fn existing(state: &State, thread: &str, request: &str) -> Result<Option<Tab>> {
    let tabs = state.tabs.lock().map_err(|_| Error::Unavailable)?;
    let tab = tabs
        .values()
        .find(|tab| tab.thread_id == thread && tab.request_id == request)
        .cloned();
    if tab.is_none() && tabs.len() >= MAX_TABS {
        return Err(Error::Limit);
    }
    Ok(tab)
}

fn create(app: &AppHandle, id: &str, url: url::Url, suspended: bool) -> Result<()> {
    let owner = app.get_webview("main").ok_or(Error::Unavailable)?;
    let label = format!("{LABEL_PREFIX}{id}");
    let mapping = super::super::mappings::lookup(&owner, &url).map_err(|_| Error::Unavailable)?;
    let builder =
        super::super::browser_builder(&owner, &label, false).map_err(|_| Error::Unavailable)?;
    // WebView2 cannot move focus into a minimized window. This tab starts in the background.
    #[cfg(windows)]
    let builder = builder.focused(false);
    let builder = match &mapping {
        Some(mapping) => mapping
            .builder(&owner, builder, false)
            .map_err(|_| Error::Unavailable)?,
        None => builder,
    };
    #[cfg(windows)]
    let (builder, popup) = super::super::platform::popups::prepare(
        &owner,
        &label,
        builder,
        super::super::platform::popups::Profile {
            mapping: mapping.clone(),
            private: false,
        },
    )
    .map_err(|_| Error::Unavailable)?;
    let bounds = super::parking::host_bounds();
    let view = owner
        .window()
        .add_child(builder, bounds.position, bounds.size)
        .map_err(|_| Error::Unavailable)?;
    let configure = || {
        #[cfg(windows)]
        super::park(&view)?;
        super::super::platform::configure(
            &view,
            ("", &std::collections::BTreeMap::new()),
            mapping.as_ref(),
            false,
        )
        .map_err(|_| Error::Unavailable)?;
        super::super::mappings::remember(&owner, &label, mapping.as_ref(), false)
            .map_err(|_| Error::Unavailable)?;
        super::media::set_suspended(&view, suspended);
        #[cfg(windows)]
        if let Some(popup) = popup {
            return popup.attach(&view).map_err(|_| Error::Unavailable);
        }
        view.navigate(url).map_err(|_| Error::Unavailable)
    };
    let result = configure();
    if result.is_err() {
        if let Err(error) = super::media::close(&view) {
            eprintln!("Browser creation cleanup failed: {error}");
        }
    }
    result
}

pub(super) fn navigate(app: &AppHandle, id: &str, url: url::Url) -> Result<()> {
    let owner = app.get_webview("main").ok_or(Error::Unavailable)?;
    let view = super::view(app, id)?;
    let mapping = super::super::mappings::lookup(&owner, &url).map_err(|_| Error::Unavailable)?;
    if super::super::mappings::matches(&owner, view.label(), mapping.as_ref(), false)
        .map_err(|_| Error::Unavailable)?
    {
        return view.navigate(url).map_err(|_| Error::Unavailable);
    }
    let bounds = view.bounds().map_err(|_| Error::Unavailable)?;
    let suspended = super::media::browser_suspended(&view);
    super::media::close(&view).map_err(|_| Error::Unavailable)?;
    create(app, id, url, suspended)?;
    // A parked Windows host has no input area. create() already restored its capture viewport.
    #[cfg(windows)]
    if bounds.size.to_physical::<u32>(1.0).width == 0 {
        return Ok(());
    }
    super::view(app, id)?
        .set_bounds(bounds)
        .map_err(|_| Error::Unavailable)
}

#[cfg(test)]
#[path = "registry_tests.rs"]
mod tests;
