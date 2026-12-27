//! Route the local agent's request to the main renderer's authenticated chat client.
use std::{
    collections::HashMap,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use serde::Serialize;
use serde_json::Value;
use tauri::{
    ipc::{Channel, JavaScriptChannelId},
    AppHandle, Manager, Webview,
};
use tokio::sync::{oneshot, Mutex};
use uuid::Uuid;

use crate::cloud::GuiCloudIdentity;

const UNAVAILABLE: &str = "REMOTE_CONVERSATION_UNAVAILABLE";
const UNKNOWN: &str = "REMOTE_CONVERSATION_UNKNOWN";
const TIMEOUT: &str = "REMOTE_CONVERSATION_TIMEOUT";
const MAX_PENDING: usize = 16;
// Connection setup, the chat handshake, and the operation each have their own bounded deadline.
const CALL_TIMEOUT: Duration = Duration::from_secs(160);

type Reply = Result<Value, String>;

struct Pending {
    reply: oneshot::Sender<Reply>,
    mutation: bool,
    submitted: bool,
}

impl Pending {
    fn interrupted(&self, fallback: &'static str) -> &'static str {
        if self.mutation && self.submitted {
            UNKNOWN
        } else {
            fallback
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Outbound {
    id: Uuid,
    device_id: String,
    identity: GuiCloudIdentity,
    params: Value,
    expires_at: u64,
}

#[derive(Default)]
struct Bridge {
    renderer: Option<(Uuid, Channel<Outbound>)>,
    pending: HashMap<Uuid, Pending>,
}

impl Bridge {
    fn attach(&mut self, id: Uuid, events: Option<Channel<Outbound>>) {
        if events.is_some()
            || self
                .renderer
                .as_ref()
                .is_some_and(|(current, _)| *current == id)
        {
            self.renderer = events.map(|channel| (id, channel));
            // Reloading the renderer invalidates outstanding requests. Never replay a write.
            for (_, pending) in self.pending.drain() {
                let error = pending.interrupted(UNAVAILABLE);
                // A timed-out caller may already have dropped its receiver.
                let _ = pending.reply.send(Err(error.into()));
            }
        }
    }

    fn begin(&mut self, call: Outbound) -> Result<oneshot::Receiver<Reply>, String> {
        if self.pending.len() >= MAX_PENDING {
            return Err(UNAVAILABLE.into());
        }
        let (_, channel) = self.renderer.as_ref().ok_or(UNAVAILABLE)?;
        let id = call.id;
        let mutation = matches!(
            call.params["name"].as_str(),
            Some("gui_create_conversation" | "gui_send_message" | "agent_project_call")
        );
        channel.send(call).map_err(|_| UNAVAILABLE)?;
        let (send, receive) = oneshot::channel();
        self.pending.insert(
            id,
            Pending {
                reply: send,
                mutation,
                submitted: false,
            },
        );
        Ok(receive)
    }

    fn dispatch(&mut self, id: Uuid) -> bool {
        self.pending
            .get_mut(&id)
            .is_some_and(|call| !std::mem::replace(&mut call.submitted, true))
    }
}

#[derive(Default)]
pub(crate) struct State(Mutex<Bridge>);

#[tauri::command]
pub(crate) async fn gui_remote_conversation_attach(
    app: AppHandle,
    window: Webview,
    id: Uuid,
    events: Option<JavaScriptChannelId>,
) -> Result<(), String> {
    super::client::require_main(&window)?;
    let state = app.try_state::<State>().ok_or(UNAVAILABLE)?;
    state
        .0
        .lock()
        .await
        .attach(id, events.map(|channel| channel.channel_on(window)));
    Ok(())
}

#[tauri::command]
pub(crate) async fn gui_remote_conversation_dispatch(
    app: AppHandle,
    window: Webview,
    id: Uuid,
) -> Result<bool, String> {
    super::client::require_main(&window)?;
    let state = app.try_state::<State>().ok_or(UNAVAILABLE)?;
    let accepted = state.0.lock().await.dispatch(id);
    Ok(accepted)
}

#[tauri::command]
pub(crate) async fn gui_remote_conversation_result(
    app: AppHandle,
    window: Webview,
    id: Uuid,
    reply: Reply,
) -> Result<(), String> {
    super::client::require_main(&window)?;
    let state = app.try_state::<State>().ok_or(UNAVAILABLE)?;
    if let Some(call) = state.0.lock().await.pending.remove(&id) {
        // A reply racing the caller's timeout needs no further delivery.
        let _ = call.reply.send(reply);
    }
    Ok(())
}

pub(crate) async fn request<R: tauri::Runtime>(
    app: &AppHandle<R>,
    identity: GuiCloudIdentity,
    device_id: String,
    params: Value,
) -> Reply {
    let state = app.try_state::<State>().ok_or(UNAVAILABLE)?;
    let id = Uuid::new_v4();
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| UNAVAILABLE)?;
    let call = Outbound {
        id,
        device_id,
        identity,
        params,
        expires_at: (now + CALL_TIMEOUT).as_millis() as u64,
    };
    let mut receive = state.0.lock().await.begin(call)?;
    let outcome = tokio::time::timeout(CALL_TIMEOUT, &mut receive).await;
    let pending = state.0.lock().await.pending.remove(&id);
    match outcome {
        Ok(Ok(reply)) => reply,
        Err(_) => receive.try_recv().unwrap_or_else(|_| {
            Err(pending
                .map_or(TIMEOUT, |call| call.interrupted(TIMEOUT))
                .into())
        }),
        Ok(Err(_)) => Err(UNAVAILABLE.into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn call() -> Outbound {
        Outbound {
            id: Uuid::new_v4(),
            device_id: "remote-device".into(),
            identity: GuiCloudIdentity {
                base_url: "https://test.invalid".into(),
                user_id: "owner".into(),
            },
            params: json!({"name":"gui_read_conversation","arguments":{"threadId":"remote-thread"}}),
            expires_at: 1_000,
        }
    }

    #[tokio::test]
    async fn channels_are_main_renderer_scoped_and_replacement_cancels_without_replay() {
        let mut bridge = Bridge::default();
        assert_eq!(bridge.begin(call()).unwrap_err(), UNAVAILABLE);
        let old = Uuid::new_v4();
        bridge.attach(old, Some(Channel::new(|_| Ok(()))));
        let pending = bridge.begin(call()).unwrap();
        let new = Uuid::new_v4();
        bridge.attach(new, Some(Channel::new(|_| Ok(()))));
        assert_eq!(pending.await.unwrap().unwrap_err(), UNAVAILABLE);
        bridge.attach(old, None);
        let outbound = call();
        let id = outbound.id;
        let receiver = bridge.begin(outbound).unwrap();
        let result = json!({"threadId":"remote-thread"});
        bridge
            .pending
            .remove(&id)
            .unwrap()
            .reply
            .send(Ok(result.clone()))
            .unwrap();
        assert_eq!(receiver.await.unwrap().unwrap(), result);
        bridge.attach(new, None);
        assert_eq!(bridge.begin(call()).unwrap_err(), UNAVAILABLE);
    }

    #[tokio::test]
    async fn only_writes_accepted_for_dispatch_have_an_unknown_outcome_on_renderer_loss() {
        let mut bridge = Bridge::default();
        let renderer = Uuid::new_v4();
        bridge.attach(renderer, Some(Channel::new(|_| Ok(()))));
        let mut mutation = call();
        mutation.params["name"] = json!("gui_send_message");
        let id = mutation.id;
        let pending = bridge.begin(mutation).unwrap();
        assert!(bridge.dispatch(id));
        assert!(!bridge.dispatch(id));
        bridge.attach(renderer, None);
        assert_eq!(pending.await.unwrap().unwrap_err(), UNKNOWN);
        assert!(!bridge.dispatch(id));
    }

    #[test]
    fn capacity_is_checked_before_dispatching_and_released_by_teardown() {
        let mut bridge = Bridge::default();
        let id = Uuid::new_v4();
        bridge.attach(id, Some(Channel::new(|_| Ok(()))));
        let pending = (0..MAX_PENDING)
            .map(|_| bridge.begin(call()).unwrap())
            .collect::<Vec<_>>();
        assert_eq!(pending.len(), MAX_PENDING);
        assert_eq!(bridge.begin(call()).unwrap_err(), UNAVAILABLE);
        bridge.attach(id, None);
        assert!(bridge.pending.is_empty());
    }
}
