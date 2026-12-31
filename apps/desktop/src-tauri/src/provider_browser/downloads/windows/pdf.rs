//! WebView2 owns signed responses and short-lived blob URLs. Keep the original response
//! private to the preview tab and publish a persistent file only on explicit download.
use super::{files, Action, Error, Result, Snapshot, Status, TRANSFERS};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::Arc,
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::AppHandle;
use tokio::sync::{oneshot, watch, OnceCell};
use uuid::Uuid;
use webview2_com::{take_pwstr, Microsoft::Web::WebView2::Win32::*};
use windows::core::PWSTR;

pub(super) struct Preview {
    pub(super) status: watch::Sender<Status>,
    pub(super) file: Arc<CachedPdf>,
}

pub(super) struct CachedPdf {
    pub(super) path: PathBuf,
    saved: OnceCell<Snapshot>,
}

impl Drop for CachedPdf {
    fn drop(&mut self) {
        let path = self.path.clone();
        // A tab can close while a save is running. The writer holds the last reference.
        tauri::async_runtime::spawn_blocking(move || {
            if let Some(directory) = path.parent() {
                if let Err(error) = fs::remove_dir_all(directory) {
                    if error.kind() != std::io::ErrorKind::NotFound {
                        eprintln!("Could not clear browser PDF cache: {}", error.kind());
                    }
                }
            }
        });
    }
}

fn pdf_name(suggested: &str, mime: &str) -> Option<String> {
    let name = Path::new(suggested).file_name()?.to_str()?;
    if name.to_ascii_lowercase().ends_with(".pdf") {
        return Some(name.to_owned());
    }
    let mime = mime.split(';').next()?.trim();
    mime.eq_ignore_ascii_case("application/pdf")
        .then(|| format!("{name}.pdf"))
}

pub(super) fn prepare(
    operation: &ICoreWebView2DownloadOperation,
    sender: Option<&ICoreWebView2>,
    uri: &str,
    suggested: &str,
) -> windows::core::Result<Option<Preview>> {
    // SAFETY: Both interfaces belong to this DownloadStarting callback on the UI apartment.
    let name = unsafe {
        let mut mime = PWSTR::null();
        operation.MimeType(&mut mime)?;
        let Some(name) = pdf_name(suggested, &take_pwstr(mime)) else {
            return Ok(None);
        };
        if let Some(view) = sender {
            let mut source = PWSTR::null();
            view.Source(&mut source)?;
            // The engine's inline PDF reader also fires DownloadStarting for its own Save button.
            if take_pwstr(source).split('#').next() == uri.split('#').next() {
                return Ok(None);
            }
        }
        name
    };
    let folder = format!("remoteai-pdf-{}", Uuid::new_v4());
    let path = std::env::temp_dir().join(folder).join(name);
    Ok(Some(Preview {
        status: watch::channel(Status::Downloading).0,
        file: Arc::new(CachedPdf {
            path,
            saved: OnceCell::new(),
        }),
    }))
}

async fn registered(
    app: &AppHandle,
    id: String,
) -> Result<(Arc<CachedPdf>, watch::Receiver<Status>, Snapshot)> {
    let (send, receive) = oneshot::channel();
    app.run_on_main_thread(move || {
        let value = TRANSFERS.with_borrow(|items| {
            let item = items.get(&id)?;
            let preview = item.preview.as_ref()?;
            Some((
                Arc::clone(&preview.file),
                preview.status.subscribe(),
                item.snapshot.clone(),
            ))
        });
        if send.send(value).is_err() {
            eprintln!("Browser PDF request closed");
        }
    })
    .map_err(|_| Error::Unavailable)?;
    receive.await.ok().flatten().ok_or(Error::Unavailable)
}

/// Wait off the UI thread. Dropping the transfer cancels pending readers.
pub(crate) async fn pdf_path(app: &AppHandle, id: Uuid) -> Option<PathBuf> {
    let (file, mut status, _) = registered(app, id.to_string()).await.ok()?;
    let ready = *status
        .wait_for(|status| matches!(status, Status::Completed | Status::Failed))
        .await
        .ok()?;
    if ready != Status::Completed {
        return None;
    }
    tauri::async_runtime::spawn_blocking(move || {
        if !file.path.symlink_metadata().ok()?.is_file() {
            return None;
        }
        file.path.canonicalize().ok()
    })
    .await
    .ok()
    .flatten()
}

pub(in crate::provider_browser::downloads) async fn save(
    app: &AppHandle,
    id: String,
) -> Result<Snapshot> {
    let (file, _, snapshot) = registered(app, id).await?;
    if snapshot.status != Status::Completed || snapshot.awaiting_confirmation {
        return Err(Error::Invalid);
    }
    let app = app.clone();
    let source = Arc::clone(&file);
    file.saved
        .get_or_try_init(|| async move {
            tauri::async_runtime::spawn_blocking(move || persist(&app, &source.path, snapshot))
                .await
                .map_err(|_| Error::Unavailable)?
        })
        .await
        .cloned()
}

fn persist(app: &AppHandle, source: &Path, mut snapshot: Snapshot) -> Result<Snapshot> {
    let id = Uuid::new_v4().to_string();
    let path = files::target(app, &id, &snapshot.name)?;
    let directory = path.parent().ok_or(Error::Invalid)?;
    let root = directory.parent().ok_or(Error::Invalid)?;
    fs::create_dir_all(root).map_err(|_| Error::Unavailable)?;
    fs::create_dir(directory).map_err(|_| Error::Unavailable)?;
    let result = copy_pdf(source, &path, snapshot.received).and_then(|size| {
        files::save_record(app, &id, &path)?;
        Ok(size)
    });
    if result.is_err() && fs::remove_dir_all(directory).is_err() {
        eprintln!("Could not clear incomplete PDF download");
    }
    snapshot.size = result?;
    snapshot.received = snapshot.size;
    snapshot.id = id;
    if let Some(url) = snapshot.download_url.take() {
        snapshot.can_copy_link = super::links::store(app, &snapshot.id, url).is_ok();
    }
    snapshot.created_at = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64;
    Ok(snapshot)
}

fn copy_pdf(source: &Path, destination: &Path, received: u64) -> Result<u64> {
    let metadata = source.symlink_metadata().map_err(|_| Error::Unavailable)?;
    if !metadata.is_file() || metadata.len() != received || received == 0 {
        return Err(Error::Invalid);
    }
    let copied = fs::copy(source, destination).map_err(|_| Error::Unavailable)?;
    if copied != received {
        return Err(Error::Unavailable);
    }
    Ok(copied)
}

pub(in crate::provider_browser) fn clear() {
    let ids = TRANSFERS.with_borrow(|items| {
        items
            .values()
            .filter(|item| item.preview.is_some())
            .map(|item| item.snapshot.id.clone())
            .collect::<Vec<_>>()
    });
    for id in ids {
        if super::execute(&id, Action::Remove).is_err() {
            eprintln!("Could not cancel browser PDF preview");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn pdf_attachments_keep_only_the_basename_and_a_pdf_extension() {
        assert_eq!(
            pdf_name("C:/temp/Plan.PDF", "application/octet-stream").as_deref(),
            Some("Plan.PDF")
        );
        assert_eq!(
            pdf_name("report", "application/pdf; charset=utf-8").as_deref(),
            Some("report.pdf")
        );
        assert_eq!(pdf_name("report.pdf.exe", "application/octet-stream"), None);
        assert_eq!(pdf_name("archive.zip", "application/zip"), None);
    }

    #[test]
    fn downloads_copy_only_a_complete_cached_pdf() {
        let fixture = tempfile::tempdir().unwrap();
        let path = fixture.path().join("cached.pdf");
        let dest = fixture.path().join("downloaded.pdf");
        fs::write(&path, b"%PDF-1.7").unwrap();
        assert!(copy_pdf(&path, &dest, 12).is_err());
        assert!(!dest.exists());
        assert_eq!(copy_pdf(&path, &dest, 8).unwrap(), 8);
        assert_eq!(fs::read(&path).unwrap(), fs::read(&dest).unwrap());
    }
}
