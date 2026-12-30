//! Only an authenticated owner session can initiate a tablet display. The coordinator
//! grant bounds its lifetime. Pixels and input stay on USB or the local LAN.
mod cursor;
mod input;
mod lease;
mod media;
mod refresh;
#[cfg(test)]
mod tests;
mod transport;
mod wire;
mod worker;

use crate::remote_desktop::{extension::Mode, permissions};
use serde::{Deserialize, Serialize};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::Manager;
use tokio::sync::{watch, Mutex};
use tokio_util::sync::CancellationToken;

const OFFER_MS: u64 = 45_000;
const GRACE: Duration = Duration::from_secs(20);
static ACTIVE: Mutex<Option<Handle>> = Mutex::const_new(None);

#[derive(Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Policy {
    Auto,
    Usb,
    Lan,
}

#[derive(Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum Route {
    Usb,
    Lan,
}

#[derive(Debug, Clone, Copy, Serialize, Eq, PartialEq)]
#[serde(rename_all = "camelCase")]
enum Failure {
    Lost,
    Denied,
    Mode,
    Driver,
    Busy,
    Ended,
    Unsupported,
    #[cfg(target_os = "macos")]
    MacPermissions,
    #[cfg(target_os = "macos")]
    MacVersion,
    AdbMissing,
    NoUsb,
    Ambiguous,
    NoLan,
    Invalid,
    Refresh,
}

impl Failure {
    fn key(self) -> String {
        match self {
            Self::Lost => "client.tabletDisplay.lost",
            Self::Denied => "client.tabletDisplay.denied",
            Self::Mode => "client.tabletDisplay.modeError",
            #[cfg(windows)]
            Self::Driver => "client.tabletDisplay.driver",
            #[cfg(target_os = "macos")]
            Self::Driver => "client.tabletDisplay.macDisplay",
            Self::Busy => "client.tabletDisplay.busy",
            Self::Ended => "client.tabletDisplay.ended",
            #[cfg(windows)]
            Self::Unsupported => "client.tabletDisplay.service",
            #[cfg(target_os = "macos")]
            Self::Unsupported => "client.tabletDisplay.unsupported",
            #[cfg(target_os = "macos")]
            Self::MacPermissions => "client.tabletDisplay.macPermissions",
            #[cfg(target_os = "macos")]
            Self::MacVersion => "client.tabletDisplay.macVersion",
            Self::Ambiguous => "client.tabletDisplay.checkUsb",
            Self::AdbMissing => "client.tabletDisplay.adbMissing",
            Self::NoUsb => "client.tabletDisplay.noUsb",
            Self::NoLan => "client.tabletDisplay.noLan",
            Self::Invalid => "client.tabletDisplay.invalid",
            Self::Refresh => "client.tabletDisplay.refreshFailed",
        }
        .into()
    }

    fn from_key(key: String) -> Self {
        if key == "client.tabletDisplay.unsupported" {
            return Self::Unsupported;
        }
        [
            Self::Denied,
            Self::Mode,
            Self::Driver,
            Self::Busy,
            Self::Ended,
            Self::Unsupported,
            #[cfg(target_os = "macos")]
            Self::MacPermissions,
            #[cfg(target_os = "macos")]
            Self::MacVersion,
        ]
        .into_iter()
        .find(|f| f.key() == key)
        .unwrap_or(Self::Lost)
    }
}

#[derive(Deserialize)]
#[serde(
    tag = "action",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub(crate) enum Request {
    Start {
        policy: Policy,
        model: String,
        mode: Mode,
        expires_at: u64,
    },
    Status {
        id: String,
        expires_at: u64,
    },
    Refresh {
        id: String,
    },
    End {
        id: String,
    },
}

#[derive(Clone, Copy, Serialize, Default, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
enum State {
    #[default]
    Waiting,
    Connecting,
    Connected,
    Paused,
    Reconnecting,
    Ended,
}

#[derive(Clone, Serialize, Default)]
pub(crate) struct Status {
    state: State,
    route: Option<Route>,
    mode: Option<Mode>,
    codec: Option<super::codec::VideoCodec>,
    fps: u32,
    received: Option<f64>,
    decoded: Option<f64>,
    #[serde(rename = "decodeMs")]
    decode_ms: Option<f64>,
    #[serde(rename = "decodePending")]
    decode_pending: Option<u64>,
    hz: Option<f32>,
    bitrate: u32,
    pending: u32,
    error: Option<String>,
    #[serde(rename = "canRefresh")]
    can_refresh: bool,
    #[serde(skip)]
    refresh: Option<refresh::Control>,
}

impl Status {
    fn connected(route: Route, mode: Mode) -> Self {
        Self {
            state: State::Connected,
            mode: Some(mode),
            route: Some(route),
            ..Default::default()
        }
    }
}

#[derive(Serialize)]
#[serde(untagged)]
pub(crate) enum Reply {
    Start { id: String, offer: wire::Offer },
    Status(Status),
    Acknowledged,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

#[derive(Clone, Copy)]
struct Grant {
    expires_at: u64,
    touched: Instant,
}

impl Grant {
    fn expiry(self) -> Result<u64, Failure> {
        let now = now_ms();
        let end = self.expires_at;
        if self.touched.elapsed() > GRACE || end <= now {
            return Err(Failure::Ended);
        }
        Ok(end.min(now + 60_000))
    }
}

struct Handle {
    id: String,
    status: watch::Receiver<Status>,
    grant: watch::Sender<Grant>,
    stop: CancellationToken,
    task: tokio::task::JoinHandle<()>,
}

async fn start(
    host: lease::Host,
    policy: Policy,
    model: String,
    mode: Mode,
    expires_at: u64,
) -> Result<Reply, Failure> {
    mode.validate().map_err(|_| Failure::Mode)?;
    let mut current = ACTIVE.lock().await;
    if current.as_ref().is_some_and(|h| !h.task.is_finished()) {
        return Err(Failure::Busy);
    }
    let auth = Grant {
        expires_at,
        touched: Instant::now(),
    };
    auth.expiry()?;
    let deadline = (now_ms() + OFFER_MS).min(expires_at);
    let (routes, offer) = transport::Routes::open(policy, model, deadline).await?;
    let (updates, status) = watch::channel(Status::default());
    let (grant, grants) = watch::channel(auth);
    let stop = CancellationToken::new();
    let id = uuid::Uuid::new_v4().to_string();
    let task = tokio::spawn(worker::run(
        host,
        routes,
        grants,
        stop.clone(),
        updates,
        deadline,
        mode,
    ));
    *current = Some(Handle {
        id: id.clone(),
        status,
        grant,
        stop,
        task,
    });
    Ok(Reply::Start { id, offer })
}

async fn status(id: &str, expires_at: u64) -> Result<Status, Failure> {
    let current = ACTIVE.lock().await;
    let handle = current
        .as_ref()
        .filter(|h| h.id == id)
        .ok_or(Failure::Ended)?;
    let last = *handle.grant.borrow();
    last.expiry()?;
    let grant = Grant {
        expires_at,
        touched: Instant::now(),
    };
    grant.expiry()?;
    handle.grant.send_replace(grant);
    let mut status = handle.status.borrow().clone();
    status.can_refresh =
        status.limited_usb() && status.refresh.as_ref().is_some_and(|c| !c.is_closed());
    Ok(status)
}

async fn end(id: Option<&str>) {
    let mut current = ACTIVE.lock().await;
    if current
        .as_ref()
        .is_some_and(|handle| id.is_none_or(|id| handle.id == id))
    {
        if let Some(handle) = current.take() {
            handle.stop.cancel();
            let _ = handle.task.await;
        }
    }
}

pub(super) async fn revoke() {
    end(None).await;
}

async fn prepare(app: tauri::AppHandle) -> Result<lease::Host, Failure> {
    let host = tokio::task::spawn_blocking(move || {
        let grants = permissions::snapshot(&app).map_err(|_| Failure::Denied)?;
        if !grants.enabled || !grants.control {
            return Err(Failure::Denied);
        }
        let root = app
            .path()
            .resource_dir()
            .map_err(|_| Failure::Unsupported)?;
        let runtime = super::encoder::runtime_path(root).map_err(|_| Failure::Unsupported)?;
        Ok(lease::Host {
            runtime,
            #[cfg(all(test, windows))]
            fixture: None,
            #[cfg(target_os = "macos")]
            settings_root: app.path().app_data_dir().map_err(|_| Failure::Denied)?,
        })
    })
    .await
    .map_err(|_| Failure::Lost)??;
    #[cfg(windows)]
    if !crate::desktop_service::control::running()
        .await
        .unwrap_or(false)
    {
        return Err(Failure::Unsupported);
    }
    Ok(host)
}

async fn handle(app: tauri::AppHandle, request: Request) -> Result<Reply, Failure> {
    match request {
        Request::Start {
            policy,
            model,
            mode,
            expires_at,
        } => start(prepare(app).await?, policy, model, mode, expires_at).await,
        Request::Status { id, expires_at } => status(&id, expires_at).await.map(Reply::Status),
        Request::Refresh { id } => {
            refresh::request(&id).await?;
            Ok(Reply::Acknowledged)
        }
        Request::End { id } => {
            end(Some(&id)).await;
            Ok(Reply::Acknowledged)
        }
    }
}

#[tauri::command]
pub(crate) async fn tablet_display(
    app: tauri::AppHandle,
    window: tauri::Webview,
    request: Request,
) -> Result<Reply, String> {
    if window.label() != "main" {
        return Err(Failure::Denied.key());
    }
    handle(app, request).await.map_err(Failure::key)
}
