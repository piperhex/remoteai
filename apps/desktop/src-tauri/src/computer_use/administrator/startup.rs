//! One startup consent can cover a pending service update and the opted-in local GUI Home.
//! Only the update runs immediately. The normal GUI entry still has to activate the grant.
use super::{
    super::{state, upgrade, ComputerError, Result, CHANGES},
    launch, pipe, status, Bootstrap, Helper, ATTEMPTED,
};
use crate::desktop_service::{self, ServiceError};
use serde::{Deserialize, Serialize};
use std::{
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::{AppHandle, Manager};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::windows::named_pipe::NamedPipeServer,
    sync::oneshot::{self, error::TryRecvError},
};
use uuid::Uuid;

pub(super) enum Trigger {
    Gui,
    Manual,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Update {
    version: String,
    completion: Uuid,
    pub(super) driver_generation: Uuid,
}

struct Reservation {
    request: Bootstrap,
    helper: Helper,
}

struct Pending {
    home_id: String,
    receiver: Mutex<Option<oneshot::Receiver<Result<Reservation>>>>,
}

type Reply = oneshot::Sender<Result<Reservation>>;

pub(crate) struct Check {
    app: AppHandle,
    home: PathBuf,
    sender: Reply,
}

impl Pending {
    fn new(home_id: String) -> (Self, Reply) {
        let (sender, receiver) = oneshot::channel();
        (
            Self {
                home_id,
                receiver: Mutex::new(Some(receiver)),
            },
            sender,
        )
    }

    async fn take(&self, request: &Bootstrap, trigger: Trigger) -> Result<Option<Helper>> {
        if self.home_id != request.home_id {
            return Ok(None);
        }
        let receiver = self
            .receiver
            .lock()
            .map_err(|_| ComputerError::Storage)?
            .take();
        let Some(mut receiver) = receiver else {
            return Ok(None);
        };
        // Only an explicit retry can replace a completed refusal. An in-flight prompt is shared.
        let result = match receiver.try_recv() {
            Ok(Err(_)) if matches!(trigger, Trigger::Manual) => return Ok(None),
            Ok(reply) => reply,
            Err(TryRecvError::Closed) => return Ok(None),
            Err(TryRecvError::Empty) => match receiver.await {
                Ok(reply) => reply,
                Err(_) => return Ok(None), // No service update or no eligible opt-in.
            },
        };
        let mut reservation = result?;
        if !reservation.request.accepts(&request.generation) {
            return match trigger {
                Trigger::Manual => Ok(None),
                Trigger::Gui => Err(ComputerError::Disabled),
            };
        }
        reservation
            .helper
            .bootstrap
            .write_u8(ACTIVATE)
            .await
            .map_err(|_| ComputerError::Administrator)?;
        Ok(Some(reservation.helper))
    }
}

/// Register before starting the asynchronous service check so an early GUI entry joins it.
pub(crate) fn begin(app: &AppHandle) -> Option<Check> {
    let home = crate::codex_home::gui_home(app).ok()?;
    let (pending, sender) = Pending::new(state::home_id(&home));
    app.manage(pending).then(|| Check {
        app: app.clone(),
        home,
        sender,
    })
}

impl Check {
    fn candidate(&self) -> Result<Option<(Bootstrap, Uuid)>> {
        let root = super::super::root()?;
        let home_id = state::home_id(&self.home);
        let _guard = CHANGES.lock().map_err(|_| ComputerError::Storage)?;
        let Some(record) = opted_in(&root, &home_id)? else {
            return Ok(None);
        };
        if status(&root, &self.home)?.active {
            return Ok(None);
        }
        let next = upgrade::reserve_generation(&self.app, &record)?;
        Ok(Some((
            Bootstrap::new(&root, home_id, record.generation),
            next,
        )))
    }

    /// Returning None is only safe before any UAC attempt. A refusal must cover both actions.
    pub(crate) fn update(self, version: &semver::Version) -> Option<desktop_service::Result<()>> {
        let (request, next) = match self.candidate() {
            Ok(request) => request?,
            Err(error) => {
                eprintln!("Computer-use startup authorization unavailable: {error}");
                return None;
            }
        };
        Some(tauri::async_runtime::block_on(async {
            let reserved = reserve(request, next, version).await;
            publish(self.sender, &state::home_id(&self.home), reserved).await
        }))
    }
}

fn opted_in(root: &Path, home_id: &str) -> Result<Option<state::Record>> {
    Ok(state::read(root, home_id)?
        .filter(|record| record.enabled && record.administrator && record.home.is_dir()))
}

async fn publish(
    sender: Reply,
    home_id: &str,
    reserved: Result<(Reservation, NamedPipeServer)>,
) -> desktop_service::Result<()> {
    let (approval, completion) = match reserved {
        Ok(reserved) => reserved,
        Err(error) => {
            // Offer the existing manual retry even if the user has not entered the GUI yet.
            if let Ok(mut attempted) = ATTEMPTED.lock() {
                attempted.insert(home_id.to_owned());
            }
            // An absent receiver just means the desktop is shutting down.
            drop(sender.send(Err(error)));
            return Err(ServiceError::Denied);
        }
    };
    // The GUI can activate its grant while the independent service update is still running.
    drop(sender.send(Ok(approval)));
    wait_for_update(completion).await
}

async fn reserve(
    mut request: Bootstrap,
    driver_generation: Uuid,
    version: &semver::Version,
) -> Result<(Reservation, NamedPipeServer)> {
    let completion = Uuid::new_v4();
    let server = pipe::server(completion, true)?;
    request.update = Some(Update {
        version: version.to_string(),
        completion,
        driver_generation,
    });
    let helper = launch(&request).await?;
    pipe::accept(&server, &helper.process).await?;
    Ok((Reservation { request, helper }, server))
}

pub(super) async fn take(
    app: Option<&AppHandle>,
    request: &Bootstrap,
    trigger: Trigger,
) -> Result<Option<Helper>> {
    let Some(pending) = app.and_then(|app| app.try_state::<Pending>()) else {
        return Ok(None);
    };
    pending.take(request, trigger).await
}

pub(super) const ACTIVATE: u8 = 1;

async fn wait_for_update(mut completion: NamedPipeServer) -> desktop_service::Result<()> {
    match tokio::time::timeout(desktop_service::UPDATE_TIMEOUT, completion.read_u8()).await {
        Ok(Ok(1)) => Ok(()),
        Ok(Ok(_)) => Err(ServiceError::Setup),
        _ => Err(ServiceError::Unavailable),
    }
}

/// The only additional privileged operation is refreshing an existing enabled service.
pub(super) async fn refresh(update: Update, owner: u32) -> Result<()> {
    let mut completion = pipe::connect(update.completion, owner).await?;
    let result =
        tokio::task::spawn_blocking(move || desktop_service::update_installed(&update.version))
            .await;
    let success = matches!(result, Ok(Ok(())));
    completion
        .write_u8(u8::from(success))
        .await
        .map_err(|_| ComputerError::Administrator)
}

#[cfg(test)]
#[path = "startup_tests.rs"]
mod tests;
