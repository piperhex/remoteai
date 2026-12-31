//! One connection per desktop process. Only typed, non-secret snapshots enter event replay.
use super::*;
use crate::codex_gui::web;
use std::{
    collections::HashMap,
    sync::{
        atomic::AtomicBool,
        mpsc::{self, SyncSender},
    },
};
use tauri::AppHandle;

mod payload;
mod releases;
mod screen;
pub(crate) use screen::*;
mod socket;
#[cfg(test)]
mod tests;

const EVENT: &str = "cloud-client-update";

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ClientUpdate {
    base_url: String,
    user_id: Option<String>,
    topic: &'static str,
    data: Value,
    sequence: u64,
}

#[derive(Default)]
struct Cache {
    sequence: u64,
    snapshots: HashMap<&'static str, ClientUpdate>,
    legacy_notified: bool,
}

impl Cache {
    fn record(
        &mut self,
        session: &Session,
        topic: &'static str,
        mut data: Value,
    ) -> Option<ClientUpdate> {
        // A null port-mappings marker permits a scoped legacy bootstrap. Never
        // overwrite a valid snapshot or signal fallback twice on reconnect.
        if (topic == "reset" || (topic == "port-mappings" && data.is_null()))
            && self.snapshots.contains_key(topic)
        {
            return None;
        }
        if topic == "unavailable" && std::mem::replace(&mut self.legacy_notified, true) {
            return None;
        }
        if topic == "releases" {
            if let Some(previous) = self.snapshots.get(topic) {
                releases::merge(&mut data, &previous.data);
            }
        }
        self.sequence += 1;
        let event = ClientUpdate {
            base_url: session.base.clone(),
            user_id: session.user.clone(),
            topic,
            data,
            sequence: self.sequence,
        };
        self.snapshots.insert(topic, event.clone());
        Some(event)
    }

    fn latest(&self) -> Vec<ClientUpdate> {
        let mut updates: Vec<_> = self.snapshots.values().cloned().collect();
        updates.sort_unstable_by_key(|update| update.sequence);
        updates
    }

    fn invalidate(&mut self) -> ClientUpdate {
        self.snapshots.clear();
        self.legacy_notified = false;
        self.sequence += 1;
        ClientUpdate {
            base_url: String::new(),
            user_id: None,
            topic: "invalidated",
            data: Value::Null,
            sequence: self.sequence,
        }
    }
}

struct Updates {
    wake: SyncSender<()>,
    stopping: AtomicBool,
    accounts_live: AtomicBool,
    cache: Mutex<Cache>,
    screens: Mutex<screen::Watches>,
}

impl Updates {
    fn new(wake: SyncSender<()>) -> Self {
        Self {
            wake,
            stopping: AtomicBool::new(false),
            accounts_live: AtomicBool::new(false),
            cache: Mutex::default(),
            screens: Mutex::default(),
        }
    }

    fn interrupt(&self) {
        // A queued wake already covers this change. A disconnected worker is shutting down.
        match self.wake.try_send(()) {
            Ok(()) | Err(mpsc::TrySendError::Full(()) | mpsc::TrySendError::Disconnected(())) => {}
        }
    }
}

struct Session {
    base: String,
    user: Option<String>,
    credentials: CloudCredentials,
    settings: AppSettings,
    generation: HookSession,
}

impl Session {
    fn capture<R: Runtime>(app: &AppHandle<R>) -> Result<Self, String> {
        let (settings, credentials) = cloud_snapshot(app)?;
        let generation = HookSession::capture(&credentials)?;
        let auth = cloud_state(&settings, &credentials);
        let base = auth
            .base_url
            .unwrap_or_default()
            .trim()
            .trim_end_matches('/')
            .to_owned();
        Ok(Self {
            base,
            user: auth.user_id.filter(|_| auth.authenticated),
            settings,
            credentials,
            generation,
        })
    }

    /// Identity changes and snapshot commits take the same local-data lock. Never hold it for I/O
    /// against the backend, including during token rotation or reconnect.
    fn commit<R: Runtime>(&self, app: &AppHandle<R>, work: impl FnOnce(&Updates)) -> bool {
        with_cloud_data(app, || {
            let state = app.state::<Updates>();
            if !self.generation.current(app) || state.stopping.load(Ordering::Acquire) {
                return Ok(false);
            }
            work(&state);
            Ok(true)
        })
        .unwrap_or(false)
    }

    fn publish<R: Runtime>(&self, app: &AppHandle<R>, topic: &'static str, data: Value) {
        self.commit(app, |state| {
            let event = state
                .cache
                .lock()
                .ok()
                .and_then(|mut cache| cache.record(self, topic, data));
            if let Some(event) = event {
                crate::update_peers::client_update(app, &self.base, topic, &event.data);
                crate::codex_gui::releases::updates::announcements::client_update(
                    app,
                    topic,
                    &event.data,
                );
                web::publish(app, EVENT, event);
            }
        });
    }
}

/// Stop accepting old frames immediately, even if the socket is still connecting.
pub(super) fn invalidate<R: Runtime>(app: &AppHandle<R>) {
    if let Some(state) = app.try_state::<Updates>() {
        state.accounts_live.store(false, Ordering::Release);
        let invalidated = state.cache.lock().ok().map(|mut cache| cache.invalidate());
        web::forget_events(app, EVENT);
        // Other hosted tabs must retire their old view even if the former cloud
        // socket is still blocked in a handshake. Never include either identity.
        if let Some(event) = invalidated {
            web::publish(app, EVENT, event);
        }
        screen::clear(&state);
        crate::update_peers::clear_client_updates(app);
        state.interrupt();
    }
}

pub(crate) fn account_updates_active<R: Runtime>(app: &AppHandle<R>) -> bool {
    app.try_state::<Updates>()
        .is_some_and(|state| state.accounts_live.load(Ordering::Acquire))
}

pub(crate) fn start_client_updates<R: Runtime>(app: &AppHandle<R>) -> std::io::Result<()> {
    let (send, receive) = mpsc::sync_channel(1);
    if app.manage(Updates::new(send)) {
        let app = app.clone();
        std::thread::Builder::new()
            .name("cloud-client-updates".into())
            .spawn(move || socket::run(&app, receive))?;
    }
    Ok(())
}

pub(crate) fn stop_client_updates<R: Runtime>(app: &AppHandle<R>) {
    if let Some(state) = app.try_state::<Updates>() {
        state.stopping.store(true, Ordering::Release);
        screen::clear(&state);
        state.interrupt();
    }
}

pub(super) fn cached<T: serde::de::DeserializeOwned, R: Runtime>(
    app: &AppHandle<R>,
    topic: &str,
) -> Option<T> {
    let state = app.try_state::<Updates>()?;
    let value = state.cache.lock().ok()?.snapshots.get(topic)?.data.clone();
    serde_json::from_value(value).ok()
}

/// Subscribe before reading this list. Sequence numbers order live events and cache replay.
#[tauri::command]
pub(crate) async fn get_cloud_client_updates<R: Runtime>(
    app: AppHandle<R>,
) -> Result<Vec<ClientUpdate>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let Some(state) = app.try_state::<Updates>() else {
            return Ok(Vec::new());
        };
        with_cloud_data(&app, || {
            let cache = state
                .cache
                .lock()
                .map_err(|_| SessionError::Unavailable.to_string())?;
            Ok(cache.latest())
        })
    })
    .await
    .map_err(|_| SessionError::Unavailable.to_string())?
}
