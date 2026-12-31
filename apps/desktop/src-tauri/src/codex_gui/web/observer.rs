//! One private outbound queue per authenticated hosted GUI socket. A private sample must
//! never enter the browser replay log or reach a different tab that uses the same watch ID.
use super::*;
use std::{collections::HashMap, sync::Arc};
use tokio::sync::{mpsc, OwnedSemaphorePermit, Semaphore};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

const MAX_MESSAGES: usize = 32;
const MAX_BYTES: usize = 16 * 1024 * 1024;
const CLOSED: &str = "client.hostedStream.closed";

#[derive(Default)]
pub(super) struct Registry {
    local: CancellationToken,
    hosted: Mutex<HashMap<Uuid, Observer>>,
}

struct Endpoint {
    id: Uuid,
    queue: mpsc::Sender<PrivateFrame>,
    space: Arc<Semaphore>,
}

pub(crate) struct PrivateFrame {
    pub(crate) message: String,
    _remaining: OwnedSemaphorePermit,
}

#[derive(Clone)]
pub(crate) struct Observer {
    endpoint: Option<Arc<Endpoint>>,
    closed: CancellationToken,
}

impl Observer {
    pub(crate) fn connection_id(&self) -> Option<String> {
        self.endpoint
            .as_ref()
            .map(|endpoint| endpoint.id.to_string())
    }

    pub(crate) async fn cancelled(&self) {
        self.closed.cancelled().await;
    }

    pub(crate) fn is_cancelled(&self) -> bool {
        self.closed.is_cancelled()
    }

    /// A stalled observer reconnects and requests a new snapshot. Dropping an arbitrary
    /// element from the queue could skip terminal output without telling its owner.
    pub(crate) fn send<R: tauri::Runtime>(
        &self,
        app: &AppHandle<R>,
        name: &str,
        payload: impl Serialize + Clone,
    ) -> Result<(), String> {
        if self.is_cancelled() {
            return Err(CLOSED.into());
        }
        let Some(endpoint) = &self.endpoint else {
            return app
                .emit_to("main", name, payload)
                .map_err(|_| CLOSED.to_owned());
        };
        let message = serde_json::to_string(&PrivateEvent {
            kind: "event",
            name,
            payload,
        })
        .map_err(|_| CLOSED.to_owned())?;
        let bytes = u32::try_from(message.len()).map_err(|_| CLOSED.to_owned())?;
        let result = endpoint
            .space
            .clone()
            .try_acquire_many_owned(bytes)
            .ok()
            .and_then(|permit| {
                endpoint
                    .queue
                    .try_send(PrivateFrame {
                        message,
                        _remaining: permit,
                    })
                    .ok()
            });
        if result.is_none() {
            self.closed.cancel();
            return Err(CLOSED.into());
        }
        Ok(())
    }
}

#[derive(Serialize)]
struct PrivateEvent<'a, T> {
    #[serde(rename = "type")]
    kind: &'static str,
    name: &'a str,
    payload: T,
}

pub(crate) fn observer<R: tauri::Runtime>(
    app: &AppHandle<R>,
    connection_id: Option<&str>,
) -> Result<Observer, String> {
    let state = app.try_state::<WebEventState>().ok_or(CLOSED)?;
    let Some(id) = connection_id else {
        return Ok(Observer {
            endpoint: None,
            closed: state.5.local.clone(),
        });
    };
    let id = Uuid::parse_str(id).map_err(|_| CLOSED)?;
    let hosted = state.5.hosted.lock().map_err(|_| CLOSED)?;
    hosted
        .get(&id)
        .filter(|observer| !observer.is_cancelled())
        .cloned()
        .ok_or_else(|| CLOSED.to_owned())
}

/// Register only after successful origin, access-key and GUI channel verification.
pub(crate) struct HostedConnection<R: tauri::Runtime> {
    app: AppHandle<R>,
    pub(crate) id: Uuid,
    receiver: mpsc::Receiver<PrivateFrame>,
    closed: CancellationToken,
}

impl<R: tauri::Runtime> HostedConnection<R> {
    pub(crate) fn register(app: &AppHandle<R>) -> Result<Self, String> {
        let id = Uuid::new_v4();
        let (queue, receiver) = mpsc::channel(MAX_MESSAGES);
        let state = app.try_state::<WebEventState>().ok_or(CLOSED)?;
        let closed = state.5.local.child_token();
        let observer = Observer {
            closed: closed.clone(),
            endpoint: Some(Arc::new(Endpoint {
                id,
                queue,
                space: Arc::new(Semaphore::new(MAX_BYTES)),
            })),
        };
        state
            .5
            .hosted
            .lock()
            .map_err(|_| CLOSED)?
            .insert(id, observer);
        Ok(Self {
            id,
            app: app.clone(),
            receiver,
            closed,
        })
    }

    pub(crate) async fn next(&mut self) -> Option<PrivateFrame> {
        tokio::select! {
            biased;
            _ = self.closed.cancelled() => None,
            message = self.receiver.recv() => message,
        }
    }
}

impl<R: tauri::Runtime> Drop for HostedConnection<R> {
    fn drop(&mut self) {
        self.closed.cancel();
        if let Some(state) = self.app.try_state::<WebEventState>() {
            if let Ok(mut hosted) = state.5.hosted.lock() {
                hosted.remove(&self.id);
            }
        }
        crate::cloud::release_screen_observer(&self.app, self.id);
    }
}

pub(crate) fn stop_observers<R: tauri::Runtime>(app: &AppHandle<R>) {
    if let Some(state) = app.try_state::<WebEventState>() {
        state.5.local.cancel();
    }
}
