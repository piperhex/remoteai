use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

pub(super) const BLOCK_BYTES: u64 = 1024 * 1024;
pub(crate) const MAX_FILE_BYTES: u64 = 65_536 * BLOCK_BYTES;
pub(super) const MAX_WRITE_BYTES: usize = 4 * 1024 * 1024;
pub(super) type Result<T> = std::result::Result<T, DownloadError>;

#[derive(Debug, thiserror::Error)]
pub(super) enum DownloadError {
    #[error("INVALID_RECORD")]
    Invalid,
    #[error("INVALID_MANIFEST")]
    Manifest,
    #[error("INTEGRITY_FAILED")]
    Integrity,
    #[error("STORAGE_FAILED")]
    Storage,
    #[error("FILE_UNAVAILABLE")]
    Missing,
    #[error("REPLAY")]
    Replay,
    #[error("RESOURCE_LIMIT")]
    Limit,
}
impl From<std::io::Error> for DownloadError {
    fn from(_: std::io::Error) -> Self {
        Self::Storage
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Task {
    pub id: String,
    pub name: String,
    pub size: u64,
    pub received: u64,
    pub status: String,
    #[serde(default)]
    pub revision: Option<String>,
    #[serde(default)]
    pub manifest: Option<Manifest>,
    // Host-owned display/source metadata is preserved, never used as a filesystem path.
    #[serde(flatten)]
    pub extra: BTreeMap<String, serde_json::Value>,
}
impl Task {
    pub(super) fn validate(&self) -> Result<()> {
        if self.id.is_empty()
            || self.id.len() > 256
            || self.size > MAX_FILE_BYTES
            || self.received > MAX_FILE_BYTES
            || !valid_name(&self.name)
        {
            return Err(DownloadError::Invalid);
        }
        Ok(())
    }
    pub(super) fn external(&self) -> bool {
        self.extra.contains_key("browser") || self.extra.contains_key("sync")
    }
    pub(super) fn ready(&self) -> bool {
        matches!(self.status.as_str(), "ready" | "completed" | "saving")
    }
}

pub(crate) fn valid_name(name: &str) -> bool {
    let stem = name
        .split('.')
        .next()
        .unwrap_or_default()
        .to_ascii_uppercase();
    let reserved = matches!(
        stem.as_str(),
        "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
    ) || ["COM", "LPT"].iter().any(|prefix| {
        stem.strip_prefix(prefix).is_some_and(|suffix| {
            matches!(
                suffix,
                "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
            )
        })
    });
    !name.is_empty()
        && name.len() <= 255
        && !name.ends_with(['.', ' '])
        && !reserved
        && !name
            .chars()
            .any(|c| c.is_control() || "/\\:<>\"|?*".contains(c))
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Manifest {
    pub version: u8,
    pub algorithm: String,
    pub manifest_id: String,
    pub size: u64,
    pub block_size: u64,
    pub block_count: usize,
    pub file_hash: String,
    pub source_version: String,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ManifestPage {
    pub manifest_id: String,
    pub page: usize,
    pub total_pages: usize,
    pub hashes: Vec<String>,
}

#[derive(Clone, Deserialize, Serialize)]
pub(super) struct Record {
    pub task: Task,
    #[serde(default)]
    pub ranges: Vec<(u64, u64)>,
    #[serde(default)]
    pub complete: bool,
    #[serde(default)]
    pub importing: bool,
}
