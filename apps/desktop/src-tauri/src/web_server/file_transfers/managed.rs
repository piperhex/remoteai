use super::super::{request_header, WebRequestSecurity};
use super::{
    operations::{self, ExportFile, TransferResult},
    tickets, TransferError,
};
use crate::download_files::hosted;
use std::io::Read;
use tauri::AppHandle;
use tiny_http::Request;

pub(super) fn process(
    app: AppHandle,
    request: &mut Request,
    route: &str,
    security: &WebRequestSecurity,
) -> Result<TransferResult, TransferError> {
    let id = request_header(request, "X-Download-Id")
        .filter(|id| !id.is_empty() && id.len() <= 256)
        .ok_or(TransferError::Invalid)?
        .to_owned();
    match route {
        "managed-write" => write(app, request, &id),
        "managed-save" if request.body_length().unwrap_or(0) == 0 => {
            tickets::ensure_capacity()?;
            let directory = operations::temporary_directory()?;
            let path = directory.path().join("download.bin");
            let filename = hosted::snapshot(&app, &id, &path).map_err(|_| TransferError::Failed)?;
            tickets::prepare(
                ExportFile {
                    directory,
                    path,
                    filename,
                },
                request,
                security,
            )
            .map(TransferResult::Download)
        }
        _ => Err(TransferError::Invalid),
    }
}

fn write(app: AppHandle, request: &mut Request, id: &str) -> Result<TransferResult, TransferError> {
    if request_header(request, "Content-Type") != Some("application/octet-stream") {
        return Err(TransferError::Invalid);
    }
    let client = request_header(request, "X-Download-Client")
        .ok_or(TransferError::Invalid)?
        .to_owned();
    let offset = request_header(request, "X-Download-Offset")
        .map(str::parse::<u64>)
        .transpose()
        .map_err(|_| TransferError::Invalid)?;
    if request
        .body_length()
        .is_some_and(|length| length > hosted::MAX_WRITE_BYTES)
    {
        return Err(TransferError::TooLarge);
    }
    let mut bytes = Vec::new();
    request
        .as_reader()
        .take(hosted::MAX_WRITE_BYTES as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| TransferError::Invalid)?;
    if bytes.len() > hosted::MAX_WRITE_BYTES {
        return Err(TransferError::TooLarge);
    }
    hosted::write(&app, id, &bytes, (offset, &client))
        .map(TransferResult::Imported)
        .map_err(|_| TransferError::Failed)
}
