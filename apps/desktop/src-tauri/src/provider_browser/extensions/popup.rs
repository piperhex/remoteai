use super::options;
use tauri::{webview::NewWindowResponse, AppHandle, Wry};
use url::Url;
use uuid::Uuid;

#[derive(Clone)]
pub(super) struct OptionsRoute {
    app: AppHandle,
    viewer: Uuid,
    declared: Url,
}

impl OptionsRoute {
    pub(super) fn new(app: &AppHandle, viewer: Uuid, declared: Url) -> Self {
        Self {
            app: app.clone(),
            viewer,
            declared,
        }
    }

    fn requested(&self, target: &Url) -> bool {
        if target.as_str().len() > super::super::MAX_BROWSER_URL_BYTES
            || !options::matches(&self.declared, target)
        {
            return false;
        }
        crate::codex_gui::web::publish(
            &self.app,
            "codex-gui-event",
            serde_json::json!({"method": "browser/extensionOptions", "params": {
                "session": self.viewer, "extension": self.declared.host_str(), "url": target.as_str()
            }}),
        );
        true
    }

    fn new_window(&self, target: &Url) -> NewWindowResponse<Wry> {
        if self.requested(target) {
            NewWindowResponse::Deny
        } else {
            NewWindowResponse::Allow
        }
    }

    fn navigation(&self, initial: &Url, target: &Url) -> bool {
        target.scheme() == "chrome-extension"
            && target.host_str() == self.declared.host_str()
            && (initial == target || !self.requested(target))
    }
}

pub(super) fn route_child(
    builder: tauri::webview::WebviewBuilder<Wry>,
    route: OptionsRoute,
    popup: &Url,
) -> tauri::webview::WebviewBuilder<Wry> {
    let initial = popup.clone();
    let navigation = route.clone();
    builder
        .initialization_script(include_str!("popup_options.js"))
        .on_navigation(move |target| navigation.navigation(&initial, target))
        .on_new_window(move |target, _| route.new_window(&target))
}
