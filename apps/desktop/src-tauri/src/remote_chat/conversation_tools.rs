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
use crate::remote_command::cua;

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
    desktop: Option<cua::Dispatch>,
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

#[derive(Serialize)]
#[serde(untagged)]
enum RendererMessage {
    Call(Outbound),
    Cancel { cancel: Uuid },
}

#[derive(Default)]
struct Bridge {
    renderer: Option<(Uuid, Channel<RendererMessage>)>,
    pending: HashMap<Uuid, Pending>,
}

impl Bridge {
    fn attach(&mut self, id: Uuid, events: Option<Channel<RendererMessage>>) {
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

    fn begin(
        &mut self,
        call: Outbound,
        desktop: Option<cua::Dispatch>,
    ) -> Result<oneshot::Receiver<Reply>, String> {
        if self.pending.len() >= MAX_PENDING
            || (call.params["name"] == cua::TOOL) != desktop.is_some()
        {
            return Err(UNAVAILABLE.into());
        }
        let (_, channel) = self.renderer.as_ref().ok_or(UNAVAILABLE)?;
        let id = call.id;
        let mutation = desktop.is_some()
            || matches!(
                call.params["name"].as_str(),
                Some("gui_create_conversation" | "gui_send_message" | "agent_project_call")
            );
        channel
            .send(RendererMessage::Call(call))
            .map_err(|_| UNAVAILABLE)?;
        let (send, receive) = oneshot::channel();
        self.pending.insert(
            id,
            Pending {
                reply: send,
                mutation,
                submitted: false,
                desktop,
            },
        );
        Ok(receive)
    }

    fn dispatch(&mut self, id: Uuid, ticket: Option<Uuid>) -> Option<Delivery> {
        let call = self.pending.get_mut(&id)?;
        if call.submitted {
            return None;
        }
        let delivery = match (&call.desktop, ticket) {
            (Some(grant), Some(ticket)) if !ticket.is_nil() => {
                Delivery::Computer(grant.clone(), ticket)
            }
            (None, None) => Delivery::Conversation,
            _ => return None,
        };
        call.submitted = true;
        Some(delivery)
    }

    fn cancel(&mut self, id: Uuid) -> Option<Pending> {
        let call = self.pending.remove(&id)?;
        if call.desktop.is_some() {
            if let Some((_, channel)) = &self.renderer {
                // Closing this tool peer also stops its dedicated driver at the destination.
                let _ = channel.send(RendererMessage::Cancel { cancel: id });
            }
        }
        Some(call)
    }
}

enum Delivery {
    Conversation,
    Computer(cua::Dispatch, Uuid),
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
    ticket: Option<Uuid>,
) -> Result<bool, String> {
    super::client::require_main(&window)?;
    let state = app.try_state::<State>().ok_or(UNAVAILABLE)?;
    let delivery = state.0.lock().await.dispatch(id, ticket);
    match delivery {
        Some(Delivery::Computer(grant, ticket)) => grant.send(app, ticket).await?,
        Some(Delivery::Conversation) => {}
        None => return Ok(false),
    }
    Ok(true)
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
        let reply = if reply.is_ok() && call.desktop.is_some() && !call.submitted {
            Err(UNAVAILABLE.into())
        } else {
            reply
        };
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
    send(app, (identity, device_id), params, None).await
}

pub(crate) async fn request_cua<R: tauri::Runtime>(
    app: &AppHandle<R>,
    grant: cua::Dispatch,
    params: Value,
) -> Reply {
    send(app, grant.destination(), params, Some(grant)).await
}

async fn send<R: tauri::Runtime>(
    app: &AppHandle<R>,
    (identity, device_id): (GuiCloudIdentity, String),
    params: Value,
    desktop: Option<cua::Dispatch>,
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
    let mut receive = state.0.lock().await.begin(call, desktop.clone())?;
    let revoked = async {
        match desktop {
            Some(grant) => grant.revoked().await,
            None => std::future::pending().await,
        }
    };
    let outcome = tokio::select! {
        outcome = tokio::time::timeout(CALL_TIMEOUT, &mut receive) => outcome,
        _ = revoked => {
            state.0.lock().await.cancel(id);
            return Err(UNKNOWN.into());
        }
    };
    match outcome {
        Ok(Ok(reply)) => reply,
        Err(_) => {
            let pending = state.0.lock().await.cancel(id);
            receive.try_recv().unwrap_or_else(|_| {
                Err(pending
                    .map_or(TIMEOUT, |call| call.interrupted(TIMEOUT))
                    .into())
            })
        }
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
    async fn only_the_bound_desktop_request_can_claim_a_single_ticket() {
        let mut bridge = Bridge::default();
        let (send, receive) = std::sync::mpsc::channel();
        bridge.attach(
            Uuid::new_v4(),
            Some(Channel::new(move |body| {
                if let tauri::ipc::InvokeResponseBody::Json(text) = body {
                    send.send(serde_json::from_str::<Value>(&text).unwrap())
                        .unwrap();
                }
                Ok(())
            })),
        );
        let device = Uuid::new_v4();
        let desktop = || Outbound {
            params: json!({"name":cua::TOOL}),
            device_id: device.to_string(),
            ..call()
        };
        let grant = cua::Dispatch::new(
            std::path::Path::new("test-only"),
            ("test-home".into(), "secret-loopback-token".into()),
            call().identity,
            device,
        );
        assert_eq!(
            bridge.begin(call(), Some(grant.clone())).unwrap_err(),
            UNAVAILABLE
        );
        assert_eq!(bridge.begin(desktop(), None).unwrap_err(), UNAVAILABLE);
        let action = desktop();
        let id = action.id;
        let _pending = bridge.begin(action, Some(grant)).unwrap();
        let event = receive.try_recv().unwrap();
        assert_eq!(event["deviceId"], device.to_string());
        assert!(!event.to_string().contains("secret-loopback-token"));
        let ticket = Uuid::new_v4();
        assert!(bridge.dispatch(id, None).is_none());
        assert!(bridge.dispatch(id, Some(Uuid::nil())).is_none());
        assert!(bridge.dispatch(Uuid::new_v4(), Some(ticket)).is_none());
        let Some(Delivery::Computer(bound, claim)) = bridge.dispatch(id, Some(ticket)) else {
            panic!("missing ticket")
        };
        let (identity, target) = bound.destination();
        assert_eq!(target, device.to_string());
        assert_eq!(identity.user_id, "owner");
        assert_eq!(claim, ticket);
        assert!(bridge.dispatch(id, Some(ticket)).is_none());
        assert_eq!(bridge.cancel(id).unwrap().interrupted(TIMEOUT), UNKNOWN);
        assert_eq!(receive.try_recv().unwrap(), json!({"cancel":id}));
        assert!(bridge.dispatch(id, Some(ticket)).is_none());
    }

    #[tokio::test]
    async fn channels_are_main_renderer_scoped_and_replacement_cancels_without_replay() {
        let mut bridge = Bridge::default();
        assert_eq!(bridge.begin(call(), None).unwrap_err(), UNAVAILABLE);
        let old = Uuid::new_v4();
        bridge.attach(old, Some(Channel::new(|_| Ok(()))));
        let pending = bridge.begin(call(), None).unwrap();
        let new = Uuid::new_v4();
        bridge.attach(new, Some(Channel::new(|_| Ok(()))));
        assert_eq!(pending.await.unwrap().unwrap_err(), UNAVAILABLE);
        bridge.attach(old, None);
        let outbound = call();
        let id = outbound.id;
        let receiver = bridge.begin(outbound, None).unwrap();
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
        assert_eq!(bridge.begin(call(), None).unwrap_err(), UNAVAILABLE);
    }

    #[tokio::test]
    async fn only_writes_accepted_for_dispatch_have_an_unknown_outcome_on_renderer_loss() {
        let mut bridge = Bridge::default();
        let renderer = Uuid::new_v4();
        bridge.attach(renderer, Some(Channel::new(|_| Ok(()))));
        let mut mutation = call();
        mutation.params["name"] = json!("gui_send_message");
        let id = mutation.id;
        let pending = bridge.begin(mutation, None).unwrap();
        assert!(bridge.dispatch(id, Some(Uuid::new_v4())).is_none());
        assert!(bridge.dispatch(id, None).is_some());
        assert!(bridge.dispatch(id, None).is_none());
        bridge.attach(renderer, None);
        assert_eq!(pending.await.unwrap().unwrap_err(), UNKNOWN);
        assert!(bridge.dispatch(id, None).is_none());
    }

    #[test]
    fn capacity_is_checked_before_dispatching_and_released_by_teardown() {
        let mut bridge = Bridge::default();
        let id = Uuid::new_v4();
        bridge.attach(id, Some(Channel::new(|_| Ok(()))));
        let pending = (0..MAX_PENDING)
            .map(|_| bridge.begin(call(), None).unwrap())
            .collect::<Vec<_>>();
        assert_eq!(pending.len(), MAX_PENDING);
        assert_eq!(bridge.begin(call(), None).unwrap_err(), UNAVAILABLE);
        bridge.attach(id, None);
        assert!(bridge.pending.is_empty());
    }
}
