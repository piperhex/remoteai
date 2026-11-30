use std::{
    fs::File,
    io::{self, Read},
    path::{Path, PathBuf},
};

use serde::{de::DeserializeOwned, Deserialize};
use serde_json::Value;
use tauri::AppHandle;
use tempfile::TempDir;
use tiny_http::Request;

use super::super::{block_on, request_header, WebRequestSecurity};
use super::{
    operations::{self, ExportFile, TransferResult},
    tickets, TransferError, EXPORT_LIMIT,
};

const METADATA_LIMIT: u64 = 16 * 1024;
const THREAD_UPLOAD_LIMIT: u64 = 512 * 1024 * 1024;
const IMAGE_LIMIT: u64 = 16 * 1024 * 1024;
const ZIP_ENTRY_LIMIT: u64 = 128 * 1024 * 1024;
const ZIP_EXPANDED_LIMIT: u64 = 1024 * 1024 * 1024;
const ZIP_MANIFEST_LIMIT: u64 = 4 * 1024 * 1024;
const ZIP_ENTRY_COUNT_LIMIT: usize = 4096;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ThreadOptions {
    home_id: Option<String>,
    #[serde(default)]
    session_ids: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ImageOptions {
    options: crate::dream_skin::DreamSkinImportOptions,
    restart_confirmed: Option<bool>,
}

pub(super) fn process(
    app: AppHandle,
    request: &mut Request,
    route: &str,
    security: &WebRequestSecurity,
) -> Result<TransferResult, TransferError> {
    match route {
        "thread-preview" | "thread-import" => {
            thread_upload(app, request, route == "thread-preview").map(TransferResult::Imported)
        }
        "dream-skin" => image_upload(app, request).map(TransferResult::Imported),
        "thread-export" => thread_export(app, request, security),
        "conversation-file" => super::conversation::export(app, request, security),
        _ => Err(TransferError::Invalid),
    }
}

fn read_metadata<T: DeserializeOwned>(reader: &mut dyn Read) -> Result<T, TransferError> {
    let mut prefix = [0_u8; 4];
    reader
        .read_exact(&mut prefix)
        .map_err(|_| TransferError::Invalid)?;
    let length = u32::from_be_bytes(prefix) as u64;
    if length == 0 || length > METADATA_LIMIT {
        return Err(TransferError::Invalid);
    }
    let mut bytes = vec![0; length as usize];
    reader
        .read_exact(&mut bytes)
        .map_err(|_| TransferError::Invalid)?;
    serde_json::from_slice(&bytes).map_err(|_| TransferError::Invalid)
}

fn receive<T: DeserializeOwned>(
    request: &mut Request,
    limit: u64,
    filename: &str,
) -> Result<(TempDir, PathBuf, T), TransferError> {
    if request_header(request, "Content-Type") != Some("application/octet-stream") {
        return Err(TransferError::Invalid);
    }
    if request
        .body_length()
        .is_some_and(|length| length as u64 > limit + METADATA_LIMIT + 4)
    {
        return Err(TransferError::TooLarge);
    }
    let metadata = read_metadata(request.as_reader())?;
    let directory = operations::temporary_directory()?;
    let path = directory.path().join(filename);
    let mut file = File::create(&path).map_err(|_| TransferError::Failed)?;
    operations::copy_upload(request.as_reader(), &mut file, limit)?;
    Ok((directory, path, metadata))
}

fn thread_upload(
    app: AppHandle,
    request: &mut Request,
    preview: bool,
) -> Result<Value, TransferError> {
    let (_directory, path, options) =
        receive::<ThreadOptions>(request, THREAD_UPLOAD_LIMIT, "sessions.zip")?;
    validate_thread_zip(&path)?;
    let path = path.to_str().ok_or(TransferError::Failed)?.to_owned();
    if preview {
        return operations::serialize(block_on(
            crate::conversation_hub::inspect_codex_thread_import(app, options.home_id, path),
        ));
    }
    let mut result =
        operations::serialize(block_on(crate::conversation_hub::unpack_codex_threads(
            app,
            options.home_id,
            path,
            options.session_ids,
        )))?;
    result["path"] = Value::String("codex-sessions.zip".into());
    Ok(result)
}

fn image_upload(app: AppHandle, request: &mut Request) -> Result<Value, TransferError> {
    let (_directory, path, options) =
        receive::<ImageOptions>(request, IMAGE_LIMIT, "image.upload")?;
    let path = path.to_str().ok_or(TransferError::Failed)?.to_owned();
    // The existing image importer validates real format/dimensions and preserves restart confirmation.
    operations::serialize(block_on(crate::dream_skin::import_dream_skin_image(
        app,
        path,
        options.options,
        options.restart_confirmed,
    )))
}

fn thread_export(
    app: AppHandle,
    request: &mut Request,
    security: &WebRequestSecurity,
) -> Result<TransferResult, TransferError> {
    if request_header(request, "Content-Type") != Some("application/json") {
        return Err(TransferError::Invalid);
    }
    let mut body = Vec::new();
    request
        .as_reader()
        .take(METADATA_LIMIT + 1)
        .read_to_end(&mut body)
        .map_err(|_| TransferError::Invalid)?;
    if body.len() as u64 > METADATA_LIMIT {
        return Err(TransferError::TooLarge);
    }
    let options: ThreadOptions =
        serde_json::from_slice(&body).map_err(|_| TransferError::Invalid)?;
    tickets::ensure_capacity()?;
    let directory = operations::temporary_directory()?;
    let filename = format!(
        "codex-sessions-{}.zip",
        chrono::Utc::now().format("%Y-%m-%d")
    );
    let path = directory.path().join(&filename);
    let destination = path.to_str().ok_or(TransferError::Failed)?.to_owned();
    let mut result = operations::serialize(block_on(crate::conversation_hub::pack_codex_threads(
        app,
        options.home_id,
        options.session_ids,
        destination,
    )))?;
    if path.metadata().map_err(|_| TransferError::Failed)?.len() > EXPORT_LIMIT {
        return Err(TransferError::TooLarge);
    }
    result["path"] = Value::String(filename.clone());
    let mut ticket = tickets::prepare(
        ExportFile {
            directory,
            path,
            filename,
        },
        request,
        security,
    )?;
    ticket.result = Some(result);
    Ok(TransferResult::Download(ticket))
}

fn validate_thread_zip(path: &Path) -> Result<(), TransferError> {
    let file = File::open(path).map_err(|_| TransferError::Failed)?;
    let mut archive = zip::ZipArchive::new(file).map_err(|_| TransferError::Invalid)?;
    if archive.len() > ZIP_ENTRY_COUNT_LIMIT {
        return Err(TransferError::TooLarge);
    }
    let mut total = 0_u64;
    for index in 0..archive.len() {
        let entry = archive
            .by_index(index)
            .map_err(|_| TransferError::Invalid)?;
        let limit = if entry.name() == "manifest.json" {
            ZIP_MANIFEST_LIMIT
        } else {
            ZIP_ENTRY_LIMIT
        };
        if entry.size() > limit {
            return Err(TransferError::TooLarge);
        }
        let actual = io::copy(&mut entry.take(limit + 1), &mut io::sink())
            .map_err(|_| TransferError::Invalid)?;
        total = total.saturating_add(actual);
        if actual > limit || total > ZIP_EXPANDED_LIMIT {
            return Err(TransferError::TooLarge);
        }
    }
    Ok(())
}

#[cfg(test)]
#[path = "specialized_tests.rs"]
mod tests;
