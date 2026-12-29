//! A menu owns one temporary device subscription. Hosted menus are also bound to the
//! lifetime of the authenticated GUI socket, even when a tab closes without cleanup.
use super::*;
use std::sync::Arc;
use tokio_util::sync::CancellationToken;

const MAX_WATCHES: usize = 64;
const FAILED: &str = "client.deviceScreen.failed";
const OFFLINE: &str = "client.deviceScreen.openComputerApp";
const UPGRADE: &str = "client.deviceScreen.updateRequired";

#[derive(Default)]
pub(super) struct Watches {
    interests: HashMap<(Option<Uuid>, String), Arc<Interest>>,
}

struct Interest {
    device: String,
    stop: CancellationToken,
    last: Arc<Mutex<Option<&'static str>>>,
}

impl Drop for Interest {
    fn drop(&mut self) {
        self.stop.cancel();
    }
}

pub(super) fn clear(state: &Updates) {
    if let Ok(mut watches) = state.screens.lock() {
        watches.interests.clear();
    }
}

pub(crate) fn release_screen_observer<R: Runtime>(app: &AppHandle<R>, owner: Uuid) {
    if let Some(state) = app.try_state::<Updates>() {
        if let Ok(mut watches) = state.screens.lock() {
            watches.interests.retain(|(id, _), _| *id != Some(owner));
        }
    }
}

#[tauri::command]
pub(crate) async fn set_cloud_screen_power_watch(
    webview: tauri::Webview,
    device_id: Option<String>,
    watch_id: String,
) -> Result<(), String> {
    if webview.label() != "main" || webview.window().label() != "main" {
        return Err(FAILED.to_owned());
    }
    subscribe_screen_power(webview.app_handle().clone(), device_id, watch_id, None).await
}

pub(crate) async fn subscribe_screen_power<R: Runtime>(
    app: AppHandle<R>,
    device_id: Option<String>,
    watch_id: String,
    connection_id: Option<Uuid>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        if !port_mappings::valid_id(&watch_id)
            || device_id
                .as_deref()
                .is_some_and(|id| !port_mappings::valid_id(id))
        {
            return Err(FAILED.to_owned());
        }
        let key = (connection_id, watch_id);
        let observer = web::observer(&app, connection_id.map(|id| id.to_string()).as_deref())?;
        let state = app.try_state::<Updates>().ok_or(FAILED)?;
        let Some(device) = device_id else {
            state
                .screens
                .lock()
                .map_err(|_| FAILED)?
                .interests
                .remove(&key);
            return Ok(());
        };
        let session = Session::capture(&app).map_err(|_| FAILED)?;
        if session.user.is_none() {
            return Err(FAILED.to_owned());
        }
        let mut watches = state.screens.lock().map_err(|_| FAILED)?;
        if !session.generation.current(&app)
            || observer.is_cancelled()
            || (!watches.interests.contains_key(&key) && watches.interests.len() >= MAX_WATCHES)
        {
            return Err(FAILED.to_owned());
        }
        let existing = watches
            .interests
            .values()
            .find(|interest| interest.device == device)
            .cloned();
        if let Some(interest) = existing {
            let last = *interest.last.lock().map_err(|_| FAILED)?;
            watches.interests.insert(key, interest);
            drop(watches);
            if let Some(reading) = last {
                session.publish(
                    &app,
                    "screen-power",
                    json!({"deviceId":device,"reading":reading}),
                );
            }
        } else {
            watches
                .interests
                .insert(key, start(app.clone(), session, device)?);
        }
        Ok(())
    })
    .await
    .map_err(|_| FAILED.to_owned())?
}

fn start<R: Runtime>(
    app: AppHandle<R>,
    session: Session,
    device: String,
) -> Result<Arc<Interest>, String> {
    let interest = Arc::new(Interest {
        device: device.clone(),
        stop: CancellationToken::new(),
        last: Arc::default(),
    });
    let screen = Screen {
        device,
        stop: interest.stop.clone(),
        last: interest.last.clone(),
    };
    std::thread::Builder::new()
        .name("cloud-screen-power".into())
        .spawn(move || socket::monitor(&app, session, screen))
        .map_err(|_| FAILED.to_owned())?;
    Ok(interest)
}

pub(super) struct Screen {
    pub(super) device: String,
    pub(super) stop: CancellationToken,
    last: Arc<Mutex<Option<&'static str>>>,
}

impl Screen {
    pub(super) fn receive<R: Runtime>(&self, app: &AppHandle<R>, session: &Session, data: &Value) {
        let reading = match data["state"].as_str() {
            Some("on") => "on",
            Some("off") => "off",
            _ => FAILED,
        };
        self.publish(app, session, reading);
    }

    pub(super) fn error<R: Runtime>(&self, app: &AppHandle<R>, session: &Session, code: &str) {
        let reading = match code {
            "device_offline" | OFFLINE => OFFLINE,
            "update_required" | UPGRADE => UPGRADE,
            _ => FAILED,
        };
        self.publish(app, session, reading);
    }

    fn publish<R: Runtime>(&self, app: &AppHandle<R>, session: &Session, reading: &'static str) {
        if self.stop.is_cancelled() {
            return;
        }
        if let Ok(mut last) = self.last.lock() {
            if last.replace(reading) == Some(reading) {
                return;
            }
        }
        session.publish(
            app,
            "screen-power",
            json!({"deviceId":self.device,"reading":reading}),
        );
    }

    /// One bootstrap for a legacy server. Reconnects and heartbeat timeouts never trigger a GET.
    pub(super) fn legacy<R: Runtime>(&self, app: &AppHandle<R>, session: &mut Session) {
        if self.stop.is_cancelled() {
            return;
        }
        let path = format!("/devices/{}/screen-power", self.device);
        let response = api_client().and_then(|client| {
            cloud_request(
                app,
                &client,
                &mut session.settings,
                &mut session.credentials,
                Method::GET,
                &path,
                None,
            )
        });
        let Ok(response) = response else {
            return self.error(app, session, FAILED);
        };
        let ok = response.status().is_success();
        let data: Value = response.json().unwrap_or_default();
        if ok {
            self.receive(app, session, &data);
        } else {
            self.error(app, session, data["message"].as_str().unwrap_or_default());
        }
    }
}
