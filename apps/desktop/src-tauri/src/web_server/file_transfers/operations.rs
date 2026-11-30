use std::{
    fs::File,
    io::{self, Read, Write},
    path::PathBuf,
};

use serde_json::Value;
use tauri::AppHandle;
use tempfile::TempDir;
use tiny_http::Request;

use super::{tickets::PreparedTicket, ImportKind, TransferError, EXPORT_LIMIT};

pub(super) enum TransferResult {
    Imported(Value),
    Download(PreparedTicket),
}

pub(super) struct ExportFile {
    pub(super) directory: TempDir,
    pub(super) path: PathBuf,
    pub(super) filename: String,
}

pub(super) fn temporary_directory() -> Result<TempDir, TransferError> {
    tempfile::Builder::new()
        .prefix("remoteai-web-transfer-")
        .tempdir()
        .map_err(|_| TransferError::Failed)
}

pub(super) fn copy_upload(
    reader: &mut dyn Read,
    writer: &mut dyn Write,
    limit: u64,
) -> Result<u64, TransferError> {
    let count = io::copy(&mut reader.take(limit + 1), writer).map_err(|_| TransferError::Failed)?;
    if count > limit {
        return Err(TransferError::TooLarge);
    }
    if count == 0 {
        return Err(TransferError::Invalid);
    }
    writer.flush().map_err(|_| TransferError::Failed)?;
    Ok(count)
}

pub(super) fn import(
    app: AppHandle,
    request: &mut Request,
    kind: ImportKind,
) -> Result<Value, TransferError> {
    if request
        .body_length()
        .is_some_and(|length| length as u64 > kind.limit())
    {
        return Err(TransferError::TooLarge);
    }
    // The random directory is private; names are constants, never browser-supplied paths or filenames.
    let directory = temporary_directory()?;
    let path = directory
        .path()
        .join(if kind == ImportKind::AccountArchive {
            "upload.cs"
        } else {
            "upload.json"
        });
    let mut file = File::create(&path).map_err(|_| TransferError::Failed)?;
    copy_upload(request.as_reader(), &mut file, kind.limit())?;
    drop(file);
    let path = path.to_str().ok_or(TransferError::Failed)?.to_owned();
    let result = match kind {
        ImportKind::Auth => serialize(crate::commands::import_auth_file(app, path)),
        ImportKind::AccountJson => serialize(crate::commands::import_account_json_file(app, path)),
        ImportKind::CompatibleJson => {
            serialize(crate::commands::import_compatible_json_file(app, path))
        }
        ImportKind::Sub2apiJson => serialize(crate::commands::import_sub2api_json_file(app, path)),
        ImportKind::AccountArchive => serialize(super::super::block_on(
            crate::account_archive::import_accounts_archive(app, path),
        )),
    };
    // RAII removes the directory after success, invalid input, disconnect or downstream failure.
    drop(directory);
    result
}

pub(super) fn serialize<T: serde::Serialize>(
    result: Result<T, String>,
) -> Result<Value, TransferError> {
    result
        .map_err(|error| match error.as_str() {
            "file_transfer_too_large" => TransferError::TooLarge,
            "DREAM_SKIN_RESTART_REQUIRED" => TransferError::RestartRequired,
            _ => TransferError::Failed,
        })
        .and_then(|value| serde_json::to_value(value).map_err(|_| TransferError::Failed))
}

pub(super) fn export(app: AppHandle, kind: &str) -> Result<ExportFile, TransferError> {
    let directory = temporary_directory()?;
    let date = chrono::Utc::now().format("%Y-%m-%d");
    let filename = match kind {
        "account-archive" => format!("codex-switch-backup-{date}.cs"),
        "diagnostics" => format!("codex-switch-diagnostics-{date}.jsonl"),
        _ => return Err(TransferError::Invalid),
    };
    let path = directory.path().join(&filename);
    let destination = path.to_str().ok_or(TransferError::Failed)?.to_owned();
    let result = if kind == "account-archive" {
        super::super::block_on(crate::account_archive::export_accounts_archive(
            app,
            destination,
        ))
    } else {
        super::super::block_on(crate::local_proxy::export_diagnostic_logs(app, destination))
    };
    result.map_err(|_| TransferError::Failed)?;
    if path.metadata().map_err(|_| TransferError::Failed)?.len() > EXPORT_LIMIT {
        return Err(TransferError::TooLarge);
    }
    Ok(ExportFile {
        directory,
        path,
        filename,
    })
}
