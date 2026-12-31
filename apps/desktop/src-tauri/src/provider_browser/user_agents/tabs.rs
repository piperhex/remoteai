use super::*;
use crate::provider_browser::{create, mappings, media, Bounds, BrowserRequest};
use std::{
    collections::{BTreeMap, HashMap},
    sync::Mutex,
};

#[derive(Default)]
struct Tabs(Mutex<HashMap<String, Binding>>);
#[derive(Clone)]
struct Binding {
    #[cfg(windows)]
    workers: service_workers::Profile,
    container: Option<(String, Option<String>, String, String, String)>,
    origin: String,
    headers: BTreeMap<String, String>,
    private: bool,
}
fn container(cache: &catalog::Cache) -> Option<(String, Option<String>, String, String, String)> {
    let p = cache.active()?;
    if !matches!(p.environment.storage.as_str(), "isolated" | "temporary")
        && p.environment.proxy.is_empty()
    {
        return None;
    }
    Some((
        cache.base.clone(),
        cache.owner.clone(),
        p.id.clone(),
        p.environment.storage.clone(),
        p.environment.proxy.clone(),
    ))
}
pub(in crate::provider_browser) fn bind(
    view: &Webview,
    headers: (&str, &BTreeMap<String, String>),
    private: bool,
) -> Result<()> {
    let app = view.app_handle();
    app.manage(Tabs::default());
    let binding = Binding {
        #[cfg(windows)]
        workers: Default::default(),
        origin: headers.0.to_string(),
        headers: headers.1.clone(),
        private,
        container: container(&catalog::current(app)?),
    };
    let state = app.state::<Tabs>();
    let mut tabs = state.0.lock().map_err(|_| BrowserError::Unavailable)?;
    tabs.retain(|label, _| app.get_webview(label).is_some());
    tabs.insert(view.label().to_string(), binding);
    Ok(())
}
#[cfg(windows)]
pub(in crate::provider_browser) fn worker_profile(
    view: &Webview,
) -> Result<service_workers::Profile> {
    network_profile(view).map(|(workers, _)| workers)
}

/// Isolated storage and proxy bindings must stay in the WebView's network context.
#[cfg(windows)]
pub(in crate::provider_browser) fn network_profile(
    view: &Webview,
) -> Result<(service_workers::Profile, bool)> {
    view.state::<Tabs>()
        .0
        .lock()
        .map_err(|_| BrowserError::Unavailable)?
        .get(view.label())
        .map(|b| (b.workers.clone(), b.container.is_some()))
        .ok_or(BrowserError::Unavailable)
}
pub(super) fn refresh(view: &Webview, cache: &catalog::Cache) -> Result<()> {
    let binding = view
        .try_state::<Tabs>()
        .map(|s| {
            s.0.lock()
                .map(|tabs| tabs.get(view.label()).cloned())
                .map_err(|_| BrowserError::Unavailable)
        })
        .transpose()?
        .flatten();
    if let Some(binding) = binding.filter(|b| b.container != container(cache)) {
        #[cfg(windows)]
        if crate::provider_browser::downloads::windows::owner::dismissed(view) {
            return media::close(view).map_err(|_| BrowserError::Unavailable);
        }
        return reopen(view, binding);
    }
    super::apply(view)
}
fn reopen(view: &Webview, binding: Binding) -> Result<()> {
    let owner = view
        .app_handle()
        .get_webview("main")
        .ok_or(BrowserError::Unavailable)?;
    let url = view.url().map_err(|_| BrowserError::Unavailable)?;
    let window = view.window();
    let scale = window
        .scale_factor()
        .map_err(|_| BrowserError::Unavailable)?;
    let rect = view.bounds().map_err(|_| BrowserError::Unavailable)?;
    let size = rect.size.to_logical::<f64>(scale);
    let pos = rect.position.to_logical::<f64>(scale);
    let visible = is_visible(view)?;
    let label = view.label().to_owned();
    let id = label
        .strip_prefix("conversation-browser-")
        .or_else(|| label.strip_prefix("provider-browser-"))
        .ok_or(BrowserError::Invalid)?
        .to_owned();
    let request = BrowserRequest {
        id,
        window_id: window
            .label()
            .strip_prefix("browser-tabs-")
            .and_then(|s| uuid::Uuid::parse_str(s).ok()),
        url: url.to_string(),
        incognito: binding.private,
        header_origin: binding.origin,
        headers: binding.headers,
        visible,
        suspend_media: media::browser_suspended(view),
        navigate: true,
        bounds: Bounds {
            x: pos.x,
            y: pos.y,
            width: size.width,
            height: size.height,
        },
    };
    let mapping = mappings::lookup(&owner, &url)?;
    media::close(view).map_err(|_| BrowserError::Unavailable)?;
    let (next, _) = create(&owner, &request, &label, mapping.as_ref())?;
    if !visible {
        next.hide().map_err(|_| BrowserError::Unavailable)?;
    }
    next.navigate(url).map_err(|_| BrowserError::Unavailable)
}
fn is_visible(view: &Webview) -> Result<bool> {
    let (send, recv) = std::sync::mpsc::sync_channel(1);
    view.with_webview(move |inner| {
        #[cfg(windows)]
        let visible = unsafe {
            let mut value = windows::core::BOOL::default();
            inner
                .controller()
                .IsVisible(&mut value)
                .map(|()| value.as_bool())
                .unwrap_or(false)
        };
        #[cfg(target_os = "macos")]
        let visible = unsafe {
            let hidden: bool =
                objc2::msg_send![inner.inner().cast::<objc2::runtime::AnyObject>(), isHidden];
            !hidden
        };
        #[cfg(target_os = "linux")]
        let visible = {
            use webkit2gtk::glib::prelude::ObjectExt;
            inner.inner().property::<bool>("visible")
        };
        let _ = send.send(visible);
    })
    .map_err(|_| BrowserError::Unavailable)?;
    recv.recv_timeout(std::time::Duration::from_secs(5))
        .map_err(|_| BrowserError::Unavailable)
}
