//! A bounded, per-connection reply queue keeps conversation I/O off the device socket.
use serde_json::{json, Value};
use std::sync::{mpsc, Arc};
use tauri::AppHandle;
use tokio::sync::{OwnedSemaphorePermit, Semaphore};

use super::RemoteControlConfig;
use crate::cloud::HookSession;

const CONCURRENT_CALLS: usize = 4;

pub(super) struct Host {
    pub enabled: bool,
    device_id: String,
    session: HookSession,
    permits: Arc<Semaphore>,
    sender: mpsc::Sender<(Value, OwnedSemaphorePermit)>,
    receiver: mpsc::Receiver<(Value, OwnedSemaphorePermit)>,
}

impl Host {
    pub fn new(config: &RemoteControlConfig) -> Self {
        let (sender, receiver) = mpsc::channel();
        Self {
            enabled: crate::cloud::webhooks::secure_endpoint(&config.websocket_url, true),
            device_id: config.device_id.clone(),
            session: config.webhook_session.clone(),
            permits: Arc::new(Semaphore::new(CONCURRENT_CALLS)),
            sender,
            receiver,
        }
    }

    pub fn notify(&self, app: &AppHandle, device_id: String, delivered: bool) {
        if !self.enabled || self.device_id != device_id || !self.session.current(app) {
            return;
        }
        let name = if delivered {
            "webhook-message"
        } else {
            "webhook-changed"
        };
        crate::codex_gui::web::publish(app, name, device_id);
    }

    pub fn submit(&self, app: &AppHandle, command_id: &str, request: Value) -> bool {
        if !self.enabled || uuid::Uuid::parse_str(command_id).is_err() {
            return false;
        }
        let Ok(permit) = self.permits.clone().try_acquire_owned() else {
            return false;
        };
        let sender = self.sender.clone();
        let id = command_id.to_owned();
        let app = app.clone();
        let session = self.session.clone();
        tauri::async_runtime::spawn(async move {
            let data = crate::codex_gui::webhook::execute(app, session, request).await;
            let response =
                json!({"type":"switch-result","commandId":id,"success":true,"data":data});
            // On reconnect, the old command must never be returned through the new account's socket.
            if sender.send((response, permit)).is_err() {
                eprintln!("Webhook connection closed before delivery of the receipt");
            }
        });
        true
    }

    pub fn responses(&self) -> impl Iterator<Item = Value> + '_ {
        // Count queued replies against the limit until the socket is ready to send them.
        self.receiver.try_iter().map(|(reply, _permit)| reply)
    }
}
