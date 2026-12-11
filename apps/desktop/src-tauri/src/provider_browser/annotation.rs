//! Trusted host registrations for the page menu; webpage content cannot choose a chat receiver.
use super::{BrowserError, TabKind};
use serde::Deserialize;
#[cfg(windows)]
use tauri::Emitter;
use tauri::Webview;

const MAX_MENU_LABEL_BYTES: usize = 256;

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Binding {
    pub token: uuid::Uuid,
    pub label: String,
    #[serde(default)]
    pub reference_label: Option<String>,
    #[serde(default)]
    pub selection_label: Option<String>,
    #[serde(default)]
    pub search_label: Option<[String; 2]>,
    #[serde(default)]
    #[cfg_attr(
        not(windows),
        expect(dead_code, reason = "Only the WebView2 menu reads this IPC field")
    )]
    pub can_reference: bool,
    #[cfg_attr(
        not(windows),
        expect(
            dead_code,
            reason = "Only the WebView2 native menu reads this required IPC field"
        )
    )]
    pub enabled: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Request {
    id: uuid::Uuid,
    kind: TabKind,
    token: uuid::Uuid,
    binding: Option<Binding>,
}

// Read only on the UI thread, including during native menu tracking. No shared lock is needed.
thread_local! {
    static BINDINGS: std::cell::RefCell<std::collections::HashMap<String, Binding>> = Default::default();
}

impl Request {
    fn validate(&self, owner: &str) -> Result<(), BrowserError> {
        if owner != "main"
            || self.binding.as_ref().is_some_and(|binding| {
                binding.token != self.token
                    || [&binding.reference_label, &binding.selection_label]
                        .into_iter()
                        .flatten()
                        .any(|label| {
                            label.is_empty()
                                || label.len() > MAX_MENU_LABEL_BYTES
                                || label.chars().any(char::is_control)
                        })
                    || binding.label.is_empty()
                    || binding.search_label.iter().flatten().any(|part| {
                        part.len() > MAX_MENU_LABEL_BYTES || part.chars().any(char::is_control)
                    })
                    || binding.label.len() > MAX_MENU_LABEL_BYTES
                    || binding.label.chars().any(char::is_control)
            })
        {
            return Err(BrowserError::Invalid);
        }
        Ok(())
    }

    fn apply(self) {
        let prefix = match self.kind {
            TabKind::Provider => "provider-browser-",
            TabKind::Conversation => "conversation-browser-",
        };
        let label = format!("{prefix}{}", self.id);
        BINDINGS.with(|bindings| {
            let mut bindings = bindings.borrow_mut();
            if let Some(binding) = self.binding {
                bindings.insert(label, binding);
            } else if bindings
                .get(&label)
                .is_some_and(|binding| binding.token == self.token)
            {
                bindings.remove(&label);
            }
        });
    }
}

#[tauri::command]
pub(crate) async fn browser_annotation_menu(
    webview: Webview,
    request: Request,
) -> Result<(), String> {
    request
        .validate(webview.label())
        .map_err(|error| error.to_string())?;
    let (send, receive) = tokio::sync::oneshot::channel();
    webview
        .run_on_main_thread(move || {
            request.apply();
            if send.send(()).is_err() {
                eprintln!("Browser annotation registration receiver closed");
            }
        })
        .map_err(|_| BrowserError::Unavailable.to_string())?;
    receive
        .await
        .map_err(|_| BrowserError::Unavailable.to_string())
}

#[cfg(any(windows, test))]
pub(super) fn current(label: &str) -> Option<Binding> {
    BINDINGS.with(|bindings| bindings.borrow().get(label).cloned())
}

#[cfg(windows)]
pub(super) enum MenuAction {
    Reference,
    Selection(String),
    Search(String),
    Annotate,
}

#[cfg(windows)]
pub(super) fn notify(app: &tauri::AppHandle, label: &str, selection: (Binding, MenuAction)) {
    let (binding, action) = selection;
    let (name, text, enabled) = match action {
        MenuAction::Reference => ("reference", None, binding.can_reference),
        MenuAction::Selection(text) => ("selection", Some(text), binding.can_reference),
        MenuAction::Search(text) => ("search", Some(text), binding.search_label.is_some()),
        MenuAction::Annotate => ("annotate", None, binding.enabled),
    };
    if !enabled || current(label).is_none_or(|current| current.token != binding.token) {
        return;
    }
    if let Err(error) = app.emit_to(
        "main",
        "browser-annotation-requested",
        serde_json::json!({ "label": label, "token": binding.token, "action": name, "text": text }),
    ) {
        eprintln!("Browser annotation request failed: {error}");
    }
}

pub(super) fn reset(webview: &Webview) {
    // A full host reload does not run React effect cleanup. Drop the previous renderer's receivers.
    if let Err(error) =
        webview.run_on_main_thread(|| BINDINGS.with(|bindings| bindings.borrow_mut().clear()))
    {
        eprintln!("Browser annotation reset failed: {error}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request(token: uuid::Uuid, binding: Option<Binding>) -> Request {
        Request {
            id: uuid::Uuid::nil(),
            kind: TabKind::Provider,
            token,
            binding,
        }
    }

    #[test]
    fn only_main_can_register_bounded_menu_copy() {
        let token = uuid::Uuid::new_v4();
        let mut value = request(
            token,
            Some(Binding {
                token,
                label: "menu".into(),
                reference_label: None,
                selection_label: None,
                search_label: None,
                can_reference: false,
                enabled: true,
            }),
        );
        assert!(value.validate("main").is_ok());
        assert!(value.validate("provider-browser-page").is_err());
        value.binding.as_mut().unwrap().label = "menu\tshortcut".into();
        assert!(value.validate("main").is_err());
        value.binding.as_mut().unwrap().label = "x".repeat(257);
        assert!(value.validate("main").is_err());
    }

    #[test]
    fn old_cleanup_cannot_remove_a_new_chat_receiver() {
        let old = uuid::Uuid::new_v4();
        let new = uuid::Uuid::new_v4();
        let label = format!("provider-browser-{}", uuid::Uuid::nil());
        request(
            new,
            Some(Binding {
                token: new,
                label: "menu".into(),
                reference_label: None,
                selection_label: None,
                search_label: None,
                can_reference: false,
                enabled: true,
            }),
        )
        .apply();
        request(old, None).apply();
        assert_eq!(current(&label).unwrap().token, new);
        request(new, None).apply();
        assert!(current(&label).is_none());
    }
}
