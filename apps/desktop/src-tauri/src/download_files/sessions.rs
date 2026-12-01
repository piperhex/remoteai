//! Per-task execution leases keep multiple desktop/LAN views from transferring the same job.
use super::{
    model::{DownloadError, Result, Task},
    storage::{Download, DownloadFileState},
    Reply,
};
use serde::{Deserialize, Serialize};
use std::{
    path::Path,
    time::{Duration, Instant},
};

const LEASE_DURATION: Duration = Duration::from_secs(30);

pub(super) struct Lease {
    client: String,
    touched: Instant,
    pause: bool,
}
impl Lease {
    pub(super) fn active(&self) -> bool {
        self.touched.elapsed() < LEASE_DURATION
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
        Operation::Claim { .. } => claim(&mut download, client).map(Reply::Saved),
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

fn claim(download: &mut Download, client: &str) -> Result<bool> {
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
