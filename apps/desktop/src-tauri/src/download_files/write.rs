use super::{
    model::{DownloadError, MAX_WRITE_BYTES},
    receiver::Receipt,
    DownloadFileState,
};
use tauri::{ipc::InvokeBody, Manager};

#[tauri::command]
pub(crate) async fn download_file_write(
    app: tauri::AppHandle,
    request: tauri::ipc::Request<'_>,
) -> Result<Receipt, String> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err(DownloadError::Invalid.to_string());
    };
    if bytes.is_empty() || bytes.len() > MAX_WRITE_BYTES {
        return Err(DownloadError::Invalid.to_string());
    }
    let header = |name: &str| request.headers().get(name).and_then(|v| v.to_str().ok());
    let id = header("x-download-id")
        .filter(|id| !id.is_empty() && id.len() <= 256)
        .ok_or_else(|| DownloadError::Invalid.to_string())?
        .to_owned();
    let offset = header("x-download-offset")
        .map(str::parse::<u64>)
        .transpose()
        .map_err(|_| DownloadError::Invalid.to_string())?;
    let client = header("x-download-client").map(str::to_owned);
    let bytes = bytes.clone();
    tauri::async_runtime::spawn_blocking(move || {
        write_bytes(
            &app,
            &id,
            &bytes,
            WriteOptions {
                offset,
                client: client.as_deref(),
            },
        )
    })
    .await
    .map_err(|_| DownloadError::Storage.to_string())?
    .map_err(|error| error.to_string())
}

pub(super) struct WriteOptions<'a> {
    pub offset: Option<u64>,
    pub client: Option<&'a str>,
}

pub(super) fn write_bytes(
    app: &tauri::AppHandle,
    id: &str,
    bytes: &[u8],
    options: WriteOptions<'_>,
) -> super::model::Result<Receipt> {
    let receipt = store_bytes(app, id, bytes, options)?;
    super::push::changed(app);
    Ok(receipt)
}

fn store_bytes(
    app: &tauri::AppHandle,
    id: &str,
    bytes: &[u8],
    options: WriteOptions<'_>,
) -> super::model::Result<Receipt> {
    if bytes.is_empty() || bytes.len() > MAX_WRITE_BYTES {
        return Err(DownloadError::Invalid);
    }
    let entry = app
        .state::<DownloadFileState>()
        .get(&super::root(app)?, id)?;
    let mut download = entry.lock().map_err(|_| DownloadError::Storage)?;
    super::sessions::check_writer(&mut download, options.client)?;
    if let Some(offset) = options.offset {
        let task = download.write(offset, bytes)?;
        return Ok(Receipt {
            complete: true,
            received: task.received,
        });
    }
    let mut receiver = download.receiver.take().ok_or(DownloadError::Invalid)?;
    let directory = download.directory.clone();
    let receipt = receiver.accept_batch(&directory, download.record()?, bytes);
    if receipt.is_ok() {
        download.receiver = Some(receiver);
    }
    receipt
}
