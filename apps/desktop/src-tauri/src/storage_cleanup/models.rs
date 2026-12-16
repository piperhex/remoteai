use serde::{Deserialize, Serialize};
use std::{path::PathBuf, time::SystemTime};

#[derive(Clone, Copy)]
pub(super) enum VersionPolicy {
    Automatic,
    Manual(SystemTime),
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Category {
    OldCli,
    Temporary,
    Logs,
}

pub(super) const CATEGORIES: [Category; 3] =
    [Category::OldCli, Category::Temporary, Category::Logs];

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Group {
    pub id: Category,
    pub bytes: u64,
    pub files: u64,
    pub skipped: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Scan {
    pub scan_id: String,
    pub groups: Vec<Group>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Request {
    pub scan_id: String,
    pub categories: Vec<Category>,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Outcome {
    pub freed_bytes: u64,
    pub removed_files: u64,
    pub skipped_files: u64,
    pub failed_files: u64,
}

#[derive(Clone)]
pub(super) struct Candidate {
    pub category: Category,
    pub path: PathBuf,
    pub bytes: u64,
    pub modified: SystemTime,
    pub directory: bool,
}

pub(super) struct Snapshot {
    pub id: String,
    pub created: SystemTime,
    pub root: PathBuf,
    pub candidates: Vec<Candidate>,
}

#[derive(Debug, thiserror::Error)]
pub(crate) enum Error {
    #[error("client.cleanup.unavailable")]
    Unavailable,
    #[error("client.cleanup.busy")]
    Busy,
    #[error("client.cleanup.expired")]
    Expired,
    #[error("client.cleanup.invalidSelection")]
    InvalidSelection,
}
