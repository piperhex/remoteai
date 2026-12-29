//! Per-task execution leases keep multiple desktop/LAN views from transferring the same job.
use super::{
    model::{DownloadError, Result, Task},
    storage::{Download, DownloadFileState},
    Reply,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    path::Path,
    sync::{Arc, OnceLock},
    time::{Duration, Instant},
};

const LEASE_DURATION: Duration = Duration::from_secs(30);

/// A live desktop view or authenticated socket holds its task leases without polling.
/// Closing the view starts the ordinary grace period for reconnecting with the same ID.
#[derive(Default)]
pub(super) struct Presence(OnceLock<Instant>);

impl Presence {
    pub(super) fn detach(&self) {
        self.0.get_or_init(Instant::now);
    }
}

pub(super) struct Lease {
    client: String,
    touched: Instant,
    pause: bool,
    presence: Option<Arc<Presence>>,
}
impl Lease {
    fn expires(&self) -> Option<Instant> {
        let last = match &self.presence {
            Some(view) => self.touched.max(*view.0.get()?),
            None => self.touched,
        };
        Some(last + LEASE_DURATION)
    }

    pub(super) fn active(&self) -> bool {
        self.expires().is_none_or(|end| end > Instant::now())
    }
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum Operation {
    Snapshot { active: Vec<String> },
    Claim { id: String },
    Release { id: String },
    Pause { id: String },
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Snapshot {
    tasks: Vec<Task>,
    active_ids: Vec<String>,
    pause_ids: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    owned_ids: Option<Vec<String>>,
}

pub(super) fn validate_client(client: &str) -> Result<()> {
    uuid::Uuid::parse_str(client)
        .map(|_| ())
        .map_err(|_| DownloadError::Invalid)
}

pub(super) fn check_writer(download: &mut Download, client: Option<&str>) -> Result<()> {
    if let Some(lease) = &mut download.lease {
        if Some(lease.client.as_str()) != client {
            return Err(DownloadError::Replay);
        }
        lease.touched = Instant::now();
    }
    Ok(())
}

pub(super) fn perform(
    state: &DownloadFileState,
    root: &Path,
    client: &str,
    operation: Operation,
) -> Result<Reply> {
    validate_client(client)?;
    let id = match &operation {
        Operation::Snapshot { active } => {
            return snapshot(state, root, client, active).map(Reply::Snapshot)
        }
        Operation::Claim { id } | Operation::Release { id } | Operation::Pause { id } => id,
    };
    let entry = state.get(root, id)?;
    let mut download = entry.lock().map_err(|_| DownloadError::Storage)?;
    match operation {
        Operation::Claim { .. } => {
            claim(&mut download, client, state.1.presence(client)).map(Reply::Saved)
        }
        Operation::Release { .. } => {
            if download
                .lease
                .as_ref()
                .is_some_and(|lease| lease.client == client)
            {
                download.lease = None;
            }
            Ok(Reply::Empty)
        }
        Operation::Pause { .. } => {
            let active = download.lease.as_mut().filter(|lease| lease.active());
            if let Some(lease) = active {
                lease.pause = true;
                return Ok(Reply::Saved(false));
            }
            download.lease = None;
            Ok(Reply::Saved(true))
        }
        Operation::Snapshot { .. } => Err(DownloadError::Invalid),
    }
}

fn claim(download: &mut Download, client: &str, presence: Option<Arc<Presence>>) -> Result<bool> {
    if download.record.is_none() {
        return Err(DownloadError::Missing);
    }
    if download
        .lease
        .as_ref()
        .is_some_and(|lease| lease.active() && lease.client != client)
    {
        return Ok(false);
    }
    download.lease = Some(Lease {
        client: client.into(),
        touched: Instant::now(),
        pause: false,
        presence,
    });
    Ok(true)
}

fn snapshot(
    state: &DownloadFileState,
    root: &Path,
    client: &str,
    active: &[String],
) -> Result<Snapshot> {
    if active.len() > 500 {
        return Err(DownloadError::Limit);
    }
    let tasks = state.list(root)?;
    let mut result = Snapshot {
        tasks,
        active_ids: vec![],
        pause_ids: vec![],
        owned_ids: None,
    };
    for task in &result.tasks {
        let entry = state.get(root, &task.id)?;
        let mut download = entry.lock().map_err(|_| DownloadError::Storage)?;
        let Some(lease) = &mut download.lease else {
            continue;
        };
        if lease.client == client && active.contains(&task.id) {
            lease.touched = Instant::now();
            if lease.pause {
                result.pause_ids.push(task.id.clone());
            }
        }
        if lease.client != client && active.contains(&task.id) {
            result.pause_ids.push(task.id.clone());
        }
        if lease.active() {
            result.active_ids.push(task.id.clone());
        }
    }
    Ok(result)
}

pub(super) struct Batch {
    pub snapshot: Snapshot,
    pub expires: Option<Instant>,
    pauses: HashMap<String, Vec<String>>,
    owned: HashMap<String, Vec<String>>,
}

impl Batch {
    pub(super) fn for_view(&mut self, client: &str) -> &Snapshot {
        self.snapshot.pause_ids = self.pauses.get(client).cloned().unwrap_or_default();
        self.snapshot.owned_ids = Some(self.owned.get(client).cloned().unwrap_or_default());
        &self.snapshot
    }
}

/// Sample disk records only once for all windows. A disconnected, still-leased executor
/// is retried at its exact expiry time, without asking any browser for lease heartbeats.
pub(super) fn batch(
    state: &DownloadFileState,
    root: &Path,
    views: &HashMap<String, Arc<Presence>>,
) -> Result<Batch> {
    let tasks = state.list(root)?;
    let mut active_ids = Vec::new();
    let mut pauses = HashMap::<String, Vec<String>>::new();
    let mut owned = HashMap::<String, Vec<String>>::new();
    let mut expires = None;
    for task in &tasks {
        let entry = state.get(root, &task.id)?;
        let mut download = entry.lock().map_err(|_| DownloadError::Storage)?;
        let Some(lease) = download.lease.as_mut().filter(|lease| lease.active()) else {
            continue;
        };
        if let Some(view) = views.get(&lease.client) {
            lease.presence = Some(view.clone());
            owned
                .entry(lease.client.clone())
                .or_default()
                .push(task.id.clone());
        }
        if let Some(end) = lease.expires() {
            expires = Some(expires.map_or(end, |old: Instant| old.min(end)));
        }
        active_ids.push(task.id.clone());
        if lease.pause {
            pauses
                .entry(lease.client.clone())
                .or_default()
                .push(task.id.clone());
        }
    }
    Ok(Batch {
        snapshot: Snapshot {
            tasks,
            active_ids,
            pause_ids: vec![],
            owned_ids: None,
        },
        expires,
        pauses,
        owned,
    })
}
