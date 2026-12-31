//! These subscriptions can only observe an existing tab or panel. No raw browser command
//! is accepted from the subscriber. The browser runtime checks tab ownership on every read.
use crate::provider_browser::{
    automation::{codex_gui_browser, Action, Request},
    extensions::{self, panel::Command},
};
use serde::Deserialize;
use serde_json::Value;
use std::time::Duration;
use tauri::AppHandle;

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub(super) enum View {
    Page { thread_id: String, tab_id: String },
    Status { thread_id: String, tab_id: String },
    Actions { tab_id: String },
    Capture { session: String },
    Measure { session: String },
}

impl View {
    pub(super) fn valid(&self) -> bool {
        fn identifier(value: &str) -> bool {
            !value.is_empty()
                && value.len() <= 128
                && value
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
        }
        match self {
            Self::Page { thread_id, tab_id } | Self::Status { thread_id, tab_id } => {
                identifier(thread_id) && uuid::Uuid::parse_str(tab_id).is_ok()
            }
            Self::Actions { tab_id } => identifier(tab_id),
            Self::Capture { session } | Self::Measure { session } => {
                uuid::Uuid::parse_str(session).is_ok()
            }
        }
    }

    pub(super) fn period(&self) -> Duration {
        Duration::from_millis(match self {
            Self::Status { .. } | Self::Actions { .. } => 2000,
            Self::Measure { .. } => 500,
            Self::Page { .. } | Self::Capture { .. } => 700,
        })
    }

    pub(super) async fn read(&self, app: &AppHandle) -> Result<Value, String> {
        let request = match self {
            Self::Page { thread_id, tab_id } | Self::Status { thread_id, tab_id } => {
                let capture = |action| {
                    codex_gui_browser(
                        app.clone(),
                        Request {
                            thread_id: thread_id.clone(),
                            tab_id: Some(tab_id.clone()),
                            action,
                        },
                    )
                };
                if matches!(self, Self::Status { .. }) {
                    let mut snapshot = capture(Action::Snapshot).await?;
                    let mut image = capture(Action::Screenshot).await?;
                    if let (Some(fields), Some(result)) = (
                        snapshot["result"].as_object_mut(),
                        image["result"].as_object_mut(),
                    ) {
                        fields.extend(std::mem::take(result));
                    }
                    return Ok(snapshot);
                }
                return capture(Action::Screenshot).await;
            }
            Self::Actions { tab_id } => extensions::Request::Actions {
                tab_id: tab_id.clone(),
                id: None,
            },
            Self::Capture { session } | Self::Measure { session } => extensions::Request::Panel {
                session: session.clone(),
                command: if matches!(self, Self::Capture { .. }) {
                    Command::Capture
                } else {
                    Command::Measure
                },
            },
        };
        codex_gui_browser(
            app.clone(),
            Request {
                thread_id: "browser-extensions".to_owned(),
                tab_id: None,
                action: Action::Extensions { request },
            },
        )
        .await
    }
}

#[cfg(test)]
mod tests {
    use super::super::status::hosted_allowed;
    use serde_json::json;

    #[test]
    fn views_are_bound_to_existing_identifiers_and_reject_commands() {
        let id = "ff1af651-4588-4617-97b1-7e27f7a29fc1";
        for view in [
            json!({"kind":"page","threadId":"one","tabId":id}),
            json!({"kind":"status","threadId":"two","tabId":id}),
            json!({"kind":"capture","session":id}),
            json!({"kind":"measure","session":id}),
            json!({"kind":"actions","tabId":"one"}),
        ] {
            assert!(hosted_allowed(
                &json!({"operation":"browserView","view":view})
            ));
        }
        for view in [
            json!({"kind":"page","threadId":"one","tabId":""}),
            json!({"kind":"status","threadId":"","tabId":id}),
            json!({"kind":"capture","session":id,"command":{"action":"close"}}),
            json!({"kind":"measure","session":"invalid"}),
            json!({"kind":"fill","tabId":id}),
        ] {
            assert!(!hosted_allowed(
                &json!({"operation":"browserView","view":view})
            ));
        }
    }
}
