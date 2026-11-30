use std::{
    fs::File,
    io::{Read, Write},
    path::Path,
};

use serde::Deserialize;
use tauri::{AppHandle, Manager};
use tiny_http::Request;

use super::super::{block_on, request_header, WebRequestSecurity};
use super::{
    operations::{self, ExportFile, TransferResult},
    tickets, TransferError, EXPORT_LIMIT,
};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct DownloadRequest {
    target: crate::codex_gui::file_actions::FileTarget,
}

pub(super) fn export(
    app: AppHandle,
    request: &mut Request,
    security: &WebRequestSecurity,
) -> Result<TransferResult, TransferError> {
    let input = read_request(request)?;
    tickets::ensure_capacity()?;
    let state = app.state::<crate::codex_gui::GuiState>();
    let source = block_on(crate::codex_gui::file_actions::hosted::resolve_download(
        &state,
        &input.target,
    ))
    .map_err(|_| TransferError::Failed)?;
    let ticket = tickets::prepare(snapshot(&source)?, request, security)?;
    Ok(TransferResult::Download(ticket))
}

fn read_request(request: &mut Request) -> Result<DownloadRequest, TransferError> {
    const MAX_REQUEST_BYTES: u64 = 16 * 1024;
    if request_header(request, "Content-Type") != Some("application/json") {
        return Err(TransferError::Invalid);
    }
    let mut body = Vec::new();
    request
        .as_reader()
        .take(MAX_REQUEST_BYTES + 1)
        .read_to_end(&mut body)
        .map_err(|_| TransferError::Invalid)?;
    if body.len() as u64 > MAX_REQUEST_BYTES {
        return Err(TransferError::TooLarge);
    }
    serde_json::from_slice(&body).map_err(|_| TransferError::Invalid)
}

fn snapshot(source: &Path) -> Result<ExportFile, TransferError> {
    let mut file = File::open(source).map_err(|_| TransferError::Failed)?;
    let metadata = file.metadata().map_err(|_| TransferError::Failed)?;
    if !metadata.is_file() {
        return Err(TransferError::Invalid);
    }
    if metadata.len() > EXPORT_LIMIT {
        return Err(TransferError::TooLarge);
    }
    let filename = source
        .file_name()
        .ok_or(TransferError::Invalid)?
        .to_string_lossy()
        .into_owned();
    let directory = operations::temporary_directory()?;
    let path = directory.path().join("download.bin");
    let mut destination = File::create(&path).map_err(|_| TransferError::Failed)?;
    let size = std::io::copy(&mut (&mut file).take(EXPORT_LIMIT + 1), &mut destination)
        .map_err(|_| TransferError::Failed)?;
    if size > EXPORT_LIMIT {
        return Err(TransferError::TooLarge);
    }
    destination.flush().map_err(|_| TransferError::Failed)?;
    drop(destination);
    Ok(ExportFile {
        directory,
        path,
        filename,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn snapshots_preserve_empty_and_binary_files_and_remove_temporary_copies() {
        let source = tempfile::tempdir().unwrap();
        let path = source.path().join("report.txt");
        for bytes in [vec![], vec![0, 128, 255, 42]] {
            std::fs::write(&path, &bytes).unwrap();
            let copy = snapshot(&path).unwrap();
            assert_eq!(copy.filename, "report.txt");
            assert_eq!(std::fs::read(&copy.path).unwrap(), bytes);
            let temporary = copy.path.clone();
            drop(copy);
            assert!(!temporary.exists());
            assert!(path.exists());
        }
    }

    #[test]
    fn snapshots_reject_oversized_sources_before_copying() {
        let source = tempfile::NamedTempFile::new().unwrap();
        source.as_file().set_len(EXPORT_LIMIT + 1).unwrap();
        assert!(matches!(
            snapshot(source.path()),
            Err(TransferError::TooLarge)
        ));
    }
}
