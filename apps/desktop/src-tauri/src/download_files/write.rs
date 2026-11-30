use tauri::{ipc::InvokeBody, Manager};

use super::{
    storage::{OpenError, MAX_CHUNK_BYTES},
    DownloadFileState,
};

#[tauri::command]
pub(crate) async fn download_file_write(
    app: tauri::AppHandle,
    request: tauri::ipc::Request<'_>,
) -> Result<(), String> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err(OpenError::Invalid.to_string());
    };
    if bytes.is_empty() || bytes.len() > MAX_CHUNK_BYTES {
        return Err(OpenError::Invalid.to_string());
    }
    let id = request
        .headers()
        .get("x-download-id")
        .and_then(|value| value.to_str().ok())
        .filter(|value| uuid::Uuid::parse_str(value).is_ok())
        .ok_or_else(|| OpenError::Invalid.to_string())?
        .to_owned();
    let bytes = bytes.clone();
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<DownloadFileState>()
            .0
            .lock()
            .map_err(|_| OpenError::Storage)?
            .write(&id, &bytes)
    })
    .await
    .map_err(|_| OpenError::Storage.to_string())?
    .map_err(|error| error.to_string())
}
