//! Viewer-owned tabs are operated in their original renderer. Only a wakeup is broadcast.
use super::{Action, Error, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    sync::{LazyLock, Mutex},
    time::{Duration, Instant},
};
use tauri::AppHandle;
use tokio::sync::oneshot;
use uuid::Uuid;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub(crate) enum Message {
    Register {
        key: Uuid,
        draft: bool,
    },
    Release {
        key: Uuid,
    },
    Take {
        key: Uuid,
        operation: Uuid,
    },
    Reply {
        key: Uuid,
        operation: Uuid,
        result: Option<Value>,
        error: Option<String>,
    },
}
struct Pending {
    id: Uuid,
    action: Option<Action>,
    send: oneshot::Sender<Result<Value>>,
}
struct Reference {
    key: Uuid,
    thread: Option<String>,
    pending: Option<Pending>,
    used: Instant,
}
type References = HashMap<Uuid, Reference>;
static TABS: LazyLock<Mutex<References>> = LazyLock::new(Default::default);
const MAX_REFERENCES: usize = 256;
const IDLE: Duration = Duration::from_secs(24 * 60 * 60);

pub(super) fn receive(thread: &str, id: &str, message: Message) -> Result<Value> {
    let id = Uuid::parse_str(id).map_err(|_| Error::Invalid)?;
    let mut tabs = TABS.lock().map_err(|_| Error::Unavailable)?;
    if let Message::Register { key, draft } = message {
        tabs.retain(|_, tab| tab.used.elapsed() < IDLE);
        if let Some(tab) = tabs.get(&id) {
            if tab.key != key {
                return Err(Error::Invalid);
            }
        } else {
            if tabs.len() >= MAX_REFERENCES {
                return Err(Error::Limit);
            }
            tabs.insert(
                id,
                Reference {
                    key,
                    thread: (!draft).then(|| thread.to_owned()),
                    pending: None,
                    used: Instant::now(),
                },
            );
        }
        return Ok(json!({}));
    }
    let tab = tabs.get_mut(&id).ok_or(Error::Missing)?;
    match message {
        Message::Release { key } if key == tab.key => {
            tabs.remove(&id);
        }
        Message::Take { key, operation } if key == tab.key => {
            let pending = tab
                .pending
                .as_mut()
                .filter(|p| p.id == operation)
                .ok_or(Error::Missing)?;
            return Ok(json!({"command":pending.action.take().ok_or(Error::Missing)?}));
        }
        Message::Reply {
            key,
            operation,
            result,
            error,
        } if key == tab.key => {
            if !tab
                .pending
                .as_ref()
                .is_some_and(|p| p.id == operation && p.action.is_none())
            {
                return Err(Error::Missing);
            }
            let pending = tab.pending.take().ok_or(Error::Missing)?;
            let value = match error.as_deref() {
                Some("market.browserStaleReference") => Err(Error::Stale),
                Some("market.browserTabUnavailable") => Err(Error::Missing),
                Some(_) => Err(Error::Unavailable),
                None => result.ok_or(Error::Invalid),
            };
            let _ = pending.send.send(value);
        }
        _ => return Err(Error::Invalid),
    }
    Ok(json!({}))
}

pub(super) fn retained(thread: &str, id: &str) -> Result<bool> {
    let id = Uuid::parse_str(id).map_err(|_| Error::Invalid)?;
    let tabs = TABS.lock().map_err(|_| Error::Unavailable)?;
    match tabs.get(&id) {
        Some(tab) if tab.thread.as_deref().is_some_and(|owner| owner != thread) => {
            Err(Error::Missing)
        }
        tab => Ok(tab.is_some()),
    }
}

pub(super) async fn execute(
    app: &AppHandle,
    thread: &str,
    id: &str,
    action: &Action,
) -> Result<Option<Value>> {
    let id = Uuid::parse_str(id).map_err(|_| Error::Invalid)?;
    let operation = Uuid::new_v4();
    let receive = {
        let mut tabs = TABS.lock().map_err(|_| Error::Unavailable)?;
        let Some(tab) = tabs.get_mut(&id) else {
            return Ok(None);
        };
        if tab.thread.as_deref().is_some_and(|owner| owner != thread) {
            return Err(Error::Missing);
        }
        if matches!(action, Action::Close) {
            return Err(Error::Invalid);
        }
        if tab.pending.is_some() {
            return Err(Error::Unavailable);
        }
        tab.thread.get_or_insert_with(|| thread.to_owned());
        tab.used = Instant::now();
        let (send, receive) = oneshot::channel();
        tab.pending = Some(Pending {
            id: operation,
            action: Some(action.clone()),
            send,
        });
        receive
    };
    crate::codex_gui::web::publish(
        app,
        "codex-gui-event",
        json!({"method":"browser/referenceAction",
        "params":{"tabId":id,"operation":operation}}),
    );
    let answer = tokio::time::timeout(Duration::from_secs(20), receive).await;
    if let Some(tab) = TABS.lock().map_err(|_| Error::Unavailable)?.get_mut(&id) {
        if tab.pending.as_ref().is_some_and(|p| p.id == operation) {
            tab.pending = None;
        }
    }
    let result = answer
        .map_err(|_| Error::Unavailable)?
        .map_err(|_| Error::Missing)??;
    Ok(Some(json!({"threadId":thread,"tabId":id,"result":result})))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quoting_a_tab_does_not_grant_other_threads_or_viewers_access() {
        let id = Uuid::new_v4().to_string();
        let key = Uuid::new_v4();
        let register = Message::Register { key, draft: false };
        receive("owner", &id, register.clone()).unwrap();
        receive("owner", &id, register).unwrap();
        assert!(retained("owner", &id).unwrap());
        assert!(matches!(retained("other", &id), Err(Error::Missing)));
        assert!(receive(
            "other",
            &id,
            Message::Release {
                key: Uuid::new_v4()
            }
        )
        .is_err());
        assert!(receive(
            "owner",
            &id,
            Message::Take {
                key,
                operation: Uuid::new_v4()
            }
        )
        .is_err());
        receive("owner", &id, Message::Release { key }).unwrap();
        assert!(!retained("owner", &id).unwrap());
    }
}
