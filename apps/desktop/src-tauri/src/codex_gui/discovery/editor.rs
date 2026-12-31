//! A tool can only save the host-created working file, never an agent-supplied filesystem path.
use super::{Grant, Module};
use crate::codex_gui::{platform::execution_path, project_editor};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    io::{Read, Write},
    path::Path,
};
use tempfile::NamedTempFile;
use uuid::Uuid;

const INLINE_TEXT: usize = 12_000;

#[derive(Debug, Clone, Copy, thiserror::Error)]
pub(super) enum Failure {
    #[error("referenceUnavailable")]
    Unavailable,
    #[error("documentChanged")]
    Changed,
    #[error("invalidDocument")]
    Invalid,
    #[error("documentTooLarge")]
    TooLarge,
    #[error("saveUnconfirmed")]
    Unconfirmed,
    #[error("readOnly")]
    ReadOnly,
    #[error("documentBusy")]
    Busy,
}

pub(super) type Result<T> = std::result::Result<T, Failure>;

pub(super) struct WorkingCopy {
    file: NamedTempFile,
    revision: Uuid,
    digest: String,
    writable: bool,
}

fn valid(module: Module, bytes: &[u8]) -> bool {
    match module {
        Module::Workbooks => project_editor::workbook_editable(bytes),
        Module::Presentations => project_editor::presentation_editable(bytes),
        Module::Notes => std::str::from_utf8(bytes).is_ok_and(|text| !text.contains('\0')),
        Module::Boards | Module::MindMap => std::str::from_utf8(bytes).is_ok(),
        Module::Lounge | Module::Webhooks => false,
    }
}

impl WorkingCopy {
    pub(super) fn create(
        root: &Path,
        data: &str,
        grant: &Grant,
        limit: usize,
    ) -> Result<(Self, Value)> {
        if data.len() > limit.div_ceil(3) * 4 {
            return Err(Failure::TooLarge);
        }
        let bytes = STANDARD.decode(data).map_err(|_| Failure::Invalid)?;
        if bytes.len() > limit {
            return Err(Failure::TooLarge);
        }
        let (suffix, format) = grant.module.format();
        let mut file = tempfile::Builder::new()
            .prefix("discover-")
            .suffix(suffix)
            .tempfile_in(root)
            .map_err(|_| Failure::Unavailable)?;
        file.write_all(&bytes).map_err(|_| Failure::Unavailable)?;
        let revision = Uuid::new_v4();
        let writable = grant.writable && valid(grant.module, &bytes);
        let mut result = json!({
            "status":"read", "module":grant.module, "documentId":grant.id, "format":format,
            "referenceId":grant.reference, "revision":revision, "canSave":writable,
            "workingPath":execution_path(file.path()), "size":bytes.len()
        });
        if !grant.module.binary() && bytes.len() <= INLINE_TEXT {
            result["text"] = json!(std::str::from_utf8(&bytes).map_err(|_| Failure::Invalid)?);
        }
        let digest = format!("{:x}", Sha256::digest(&bytes));
        Ok((
            Self {
                file,
                revision,
                digest,
                writable,
            },
            result,
        ))
    }

    pub(super) fn change(
        &self,
        grant: &Grant,
        revision: Uuid,
        text: Option<String>,
        limit: usize,
    ) -> Result<Value> {
        if !self.writable || !grant.writable {
            return Err(Failure::ReadOnly);
        }
        if self.revision != revision {
            return Err(Failure::Changed);
        }
        let bytes = match text {
            Some(_) if grant.module.binary() => return Err(Failure::Invalid),
            Some(value) => value.into_bytes(),
            None => self.read(limit)?,
        };
        if bytes.len() > limit {
            return Err(Failure::TooLarge);
        }
        if !valid(grant.module, &bytes) {
            return Err(Failure::Invalid);
        }
        Ok(
            json!({"action":"save", "module":grant.module, "id":grant.id, "limit":limit,
            "revision":self.digest, "data":STANDARD.encode(bytes)}),
        )
    }

    fn read(&self, limit: usize) -> Result<Vec<u8>> {
        // reopen is tied to the original file identity, including on Windows. Never follow a replacement link.
        let mut bytes = Vec::new();
        self.file
            .reopen()
            .map_err(|_| Failure::Invalid)?
            .take(limit as u64 + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| Failure::Invalid)?;
        Ok(bytes)
    }
}
