use super::super::{Error, Result};
use serde::{Deserialize, Serialize};
use tauri::{webview::WebviewBuilder, AppHandle, Webview, Wry};
use url::Url;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Open {
    extension: Option<String>,
    options_url: Option<Url>,
    popup_url: Option<Url>,
    tab_id: Option<String>,
    viewer_session: Option<uuid::Uuid>,
}

pub(super) struct Page {
    pub(super) address: Url,
    pub(super) options: bool,
    popup: bool,
    #[cfg(windows)]
    popup_context: Option<String>,
    #[cfg(windows)]
    route: Option<super::super::popup::OptionsRoute>,
}

impl Page {
    pub(super) fn resolve(app: &AppHandle, request: Open) -> Result<Self> {
        match request.extension.as_deref() {
            Some(id) => Self::extension(app, id, &request),
            None if request.options_url.is_none() && request.popup_url.is_none() => {
                Self::assistant()
            }
            None => Err(Error::Invalid),
        }
    }

    fn new(address: Url) -> Self {
        Self {
            address,
            options: false,
            popup: false,
            #[cfg(windows)]
            popup_context: None,
            #[cfg(windows)]
            route: None,
        }
    }

    fn assistant() -> Result<Self> {
        #[cfg(debug_assertions)]
        if let Ok(value) = std::env::var("CSW_BROWSER_PANEL_TEST_URL") {
            let url = Url::parse(&value).map_err(|_| Error::Invalid)?;
            if url.scheme() == "http" && url.host_str() == Some("127.0.0.1") {
                return Ok(Self::new(url));
            }
            return Err(Error::Invalid);
        }
        Url::parse("https://codex.onepiper.cloud/web/")
            .map(Self::new)
            .map_err(|_| Error::Invalid)
    }

    #[cfg(not(windows))]
    fn extension(_: &AppHandle, _: &str, _: &Open) -> Result<Self> {
        Err(Error::Unsupported)
    }

    #[cfg(windows)]
    fn extension(app: &AppHandle, id: &str, request: &Open) -> Result<Self> {
        use super::super::{actions, manager, options, popup, read, root, windows};
        let root = root(app)?;
        let catalog = read(&root)?;
        let record = catalog
            .entries
            .iter()
            .find(|r| r.id == id)
            .ok_or(Error::Missing)?;
        if !windows::execute(&manager(app)?, windows::Operation::List)?
            .iter()
            .any(|entry| entry.id == id && entry.enabled)
        {
            return Err(Error::Missing);
        }
        let package = root.join(&record.directory);
        match (&request.options_url, &request.popup_url) {
            (Some(url), None) => {
                options::declared(&package, id).ok_or(Error::Missing)?;
                options::package_page(&package, id, url)?;
                Ok(Self {
                    options: true,
                    ..Self::new(url.clone())
                })
            }
            (None, Some(url)) => {
                options::package_page(&package, id, url)?;
                let route = request.viewer_session.and_then(|viewer| {
                    options::declared(&package, id)
                        .map(|opt| popup::OptionsRoute::new(app, viewer, opt))
                });
                Ok(Self {
                    popup: true,
                    route,
                    popup_context: Some(actions::popup_context(
                        app,
                        request.tab_id.as_deref(),
                        record,
                        url,
                    )?),
                    ..Self::new(url.clone())
                })
            }
            (None, None) => {
                let path = record.manifest.side_panel.as_ref().ok_or(Error::Missing)?;
                let url = Url::parse(&format!("chrome-extension://{id}/{path}"))
                    .map_err(|_| Error::Invalid)?;
                options::package_page(&package, id, &url)?;
                Ok(Self::new(url))
            }
            _ => Err(Error::Invalid),
        }
    }

    pub(super) fn is_popup(&self) -> bool {
        self.popup
    }

    pub(super) fn reopen(&self, browser: &Webview) -> Result<()> {
        let current = browser.url().map_err(|_| Error::Engine)?;
        if !allowed(&self.address, &current)
            || self.popup && !super::super::options::matches(&self.address, &current)
        {
            return Err(Error::Invalid);
        }
        if self.options && current != self.address {
            browser
                .navigate(self.address.clone())
                .map_err(|_| Error::Engine)?;
        }
        Ok(())
    }

    pub(super) fn builder(
        &self,
        builder: WebviewBuilder<Wry>,
        app: &AppHandle,
        session: &str,
    ) -> WebviewBuilder<Wry> {
        #[cfg(windows)]
        let builder = match &self.popup_context {
            Some(script) => builder.initialization_script(script),
            None => builder,
        };
        #[cfg(windows)]
        if let Some(route) = self.route.clone() {
            return super::super::popup::route_child(builder, route, &self.address);
        }
        let declared = self.address.clone();
        if self.options {
            let app = app.clone();
            let session = session.to_owned();
            let origin = app.config().build.dev_url.as_ref().map(|url| url.origin());
            let open_link = move |url: &Url| {
                if url.as_str().len() <= crate::provider_browser::MAX_BROWSER_URL_BYTES
                    && crate::provider_browser::allowed_url(url, origin.as_ref())
                {
                    crate::codex_gui::web::publish(
                        &app,
                        "codex-gui-event",
                        serde_json::json!({"method": "browser/extensionOptionsLink",
                            "params": {"session": session, "url": url}}),
                    );
                }
            };
            let popup = open_link.clone();
            return builder
                .on_navigation(move |url| {
                    if allowed(&declared, url) {
                        return true;
                    }
                    open_link(url);
                    false
                })
                .on_new_window(move |url, _| {
                    popup(&url);
                    tauri::webview::NewWindowResponse::Deny
                });
        }
        builder.on_navigation(move |url| allowed(&declared, url))
    }
}

fn allowed(declared: &Url, url: &Url) -> bool {
    if declared.scheme() == "chrome-extension" {
        // url::Origin treats chrome-extension origins as opaque. Compare the authority explicitly.
        return declared
            .host_str()
            .is_some_and(|id| super::super::options::owns(id, url));
    }
    url.origin() == declared.origin()
}
