use super::{
    round::{Analysis, Sample},
    Failure, Result, Selection,
};
use serde::Serialize;
use std::{
    collections::VecDeque,
    sync::{Arc, Mutex, MutexGuard},
    time::{Duration, Instant},
};
use uuid::Uuid;

const MAX_RECENT: usize = 16;
const RETENTION: Duration = Duration::from_secs(10 * 60);

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum Phase {
    Running,
    Cancelling,
    Cancelled,
    Complete,
    Failed,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Progress {
    pub(super) phase: Phase,
    pub(super) samples: Vec<Sample>,
    pub(super) analysis: Option<Analysis>,
    pub(super) failure: Option<Failure>,
}

struct Job {
    id: Uuid,
    selection: Selection,
    progress: Progress,
    finished: Option<Instant>,
}

/// One active round per host. Retain only bounded, non-sensitive results for reconnects.
#[derive(Clone, Default)]
pub(crate) struct Registry(Arc<Mutex<VecDeque<Job>>>);

impl Registry {
    fn jobs(&self) -> MutexGuard<'_, VecDeque<Job>> {
        let mut jobs = self
            .0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        jobs.retain(|job| job.finished.is_none_or(|end| end.elapsed() < RETENTION));
        jobs
    }

    pub(super) fn begin(&self, id: Uuid, target: &Selection) -> Result<(Progress, bool)> {
        if id.get_version_num() != 4
            || id.get_variant() != uuid::Variant::RFC4122
            || target.id.is_empty()
            || target.id.len() > 256
            || !target
                .id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
            || target.model.trim().is_empty()
            || target.model.len() > 512
            || target.model.chars().any(char::is_control)
        {
            return Err(Failure::Unavailable);
        }
        let mut jobs = self.jobs();
        if let Some(job) = jobs.iter().find(|job| job.id == id) {
            if &job.selection != target {
                return Err(Failure::Unavailable);
            }
            return Ok((job.progress.clone(), false));
        }
        if jobs.iter().any(|job| job.finished.is_none()) {
            return Err(Failure::Busy);
        }
        if jobs.len() >= MAX_RECENT {
            jobs.pop_front();
        }
        let progress = Progress {
            phase: Phase::Running,
            samples: Vec::new(),
            analysis: None,
            failure: None,
        };
        jobs.push_back(Job {
            id,
            selection: target.clone(),
            progress: progress.clone(),
            finished: None,
        });
        Ok((progress, true))
    }

    fn update(&self, id: Uuid, edit: impl FnOnce(&mut Progress)) -> Result<Progress> {
        let mut jobs = self.jobs();
        let job = jobs
            .iter_mut()
            .find(|job| job.id == id)
            .ok_or(Failure::Expired)?;
        if job.finished.is_none() {
            edit(&mut job.progress);
        }
        Ok(job.progress.clone())
    }

    pub(super) fn status(&self, id: Uuid) -> Result<Progress> {
        self.update(id, |_| {})
    }

    pub(super) fn cancel(&self, id: Uuid) -> Result<Progress> {
        self.update(id, |progress| progress.phase = Phase::Cancelling)
    }

    pub(super) fn active(&self, id: Uuid) -> Result<()> {
        match self.status(id)?.phase {
            Phase::Running => Ok(()),
            _ => Err(Failure::Interrupted),
        }
    }

    pub(super) fn record(&self, id: Uuid, sample: Sample) -> Result<()> {
        self.update(id, |progress| progress.samples.push(sample))?;
        self.active(id)
    }

    pub(super) fn finish(&self, id: Uuid, result: Result<Analysis>) {
        let mut jobs = self.jobs();
        let Some(job) = jobs
            .iter_mut()
            .find(|job| job.id == id && job.finished.is_none())
        else {
            return;
        };
        let progress = &mut job.progress;
        progress.phase = match result {
            _ if progress.phase == Phase::Cancelling => Phase::Cancelled,
            Ok(value) => {
                progress.analysis = Some(value);
                Phase::Complete
            }
            Err(error) => {
                progress.failure = Some(error);
                Phase::Failed
            }
        };
        job.finished = Some(Instant::now());
    }
}
