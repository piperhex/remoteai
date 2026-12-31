//! The main renderer drains launch requests in order, even when the first window is still starting.
mod target;
#[cfg(test)]
mod tests;

use serde::Serialize;
use std::{fs, io::Read, path::Path};
use target::{Document, Target};
use tauri::{AppHandle, Emitter, Manager, State, Webview};
use tokio::sync::{mpsc, Mutex};
use uuid::Uuid;

pub(crate) use target::invalid_shell_launch;
const MAX_PENDING: usize = 256;

#[derive(Debug, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum OpenRequest {
    Website { url: url::Url },
    Html { url: url::Url },
    Pdf { url: url::Url },
    Document { id: Uuid, name: String },
}

#[derive(Debug, Serialize, thiserror::Error, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) enum OpenError {
    #[error("unavailable")]
    Unavailable,
    #[error("tooLarge")]
    TooLarge,
}

struct Inbox {
    receiver: mpsc::Receiver<Target>,
    grant: Option<(Uuid, Document)>,
}

/// Keep paths in the native process. Each document can be consumed once, until the next request.
pub(crate) struct OpenQueue {
    sender: mpsc::Sender<Target>,
    inbox: Mutex<Inbox>,
}

impl OpenQueue {
    fn new() -> Self {
        let (sender, receiver) = mpsc::channel(MAX_PENDING);
        Self {
            sender,
            inbox: Mutex::new(Inbox {
                receiver,
                grant: None,
            }),
        }
    }

    pub(crate) fn startup(headless: bool) -> Self {
        let queue = Self::new();
        if !headless {
            let cwd = std::env::current_dir().unwrap_or_default();
            let args: Vec<_> = std::env::args_os()
                .map(|value| value.to_string_lossy().into_owned())
                .collect();
            queue.push(target::arguments(&args, &cwd));
        }
        queue
    }

    fn push(&self, targets: impl IntoIterator<Item = Target>) -> bool {
        let mut added = false;
        for target in targets {
            if self.sender.try_send(target).is_err() {
                eprintln!("Desktop open queue is full");
                break;
            }
            added = true;
        }
        added
    }

    async fn take(&self) -> Option<OpenRequest> {
        let mut inbox = self.inbox.lock().await;
        inbox.grant = None;
        Some(match inbox.receiver.try_recv().ok()? {
            Target::Website(url) => OpenRequest::Website { url },
            Target::Html(url) => OpenRequest::Html { url },
            Target::Pdf(url) => OpenRequest::Pdf { url },
            Target::Document(file) => {
                let id = Uuid::new_v4();
                let name = file.path.file_name()?.to_str()?.to_owned();
                inbox.grant = Some((id, file));
                OpenRequest::Document { id, name }
            }
        })
    }

    async fn claim(&self, id: Uuid) -> Result<Document, OpenError> {
        self.inbox
            .lock()
            .await
            .grant
            .take_if(|(key, _)| *key == id)
            .map(|(_, document)| document)
            .ok_or(OpenError::Unavailable)
    }
}

fn deliver(app: &AppHandle, targets: impl IntoIterator<Item = Target>) {
    if app.state::<OpenQueue>().push(targets) && app.emit_to("main", "desktop-open", ()).is_err() {
        eprintln!("Could not notify the dashboard about an open request");
    }
}

pub(crate) fn second_launch(app: &AppHandle, args: &[String], cwd: &str) {
    deliver(app, target::arguments(args, Path::new(cwd)));
    crate::system_tray::show_dashboard(app);
}

// Finder and Launch Services use native open events. Never accept file grants via a JS event.
#[cfg(target_os = "macos")]
pub(crate) fn opened(app: &AppHandle, urls: &[url::Url]) {
    let targets = urls
        .iter()
        .cloned()
        .filter_map(target::from_url)
        .collect::<Vec<_>>();
    if !targets.is_empty() {
        deliver(app, targets);
        crate::system_tray::show_dashboard(app);
    }
}

fn read(document: Document) -> Result<Vec<u8>, OpenError> {
    let Document { path, limit } = document;
    let metadata = fs::metadata(&path).map_err(|_| OpenError::Unavailable)?;
    if !metadata.is_file() {
        return Err(OpenError::Unavailable);
    }
    if metadata.len() > limit {
        return Err(OpenError::TooLarge);
    }
    let file = fs::File::open(path).map_err(|_| OpenError::Unavailable)?;
    let mut bytes = Vec::with_capacity(metadata.len() as usize);
    file.take(limit + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| OpenError::Unavailable)?;
    if bytes.len() as u64 > limit {
        return Err(OpenError::TooLarge);
    }
    Ok(bytes)
}

#[tauri::command]
pub(crate) async fn take_desktop_open(
    webview: Webview,
    queue: State<'_, OpenQueue>,
) -> Result<Option<OpenRequest>, OpenError> {
    if webview.label() != "main" {
        return Err(OpenError::Unavailable);
    }
    Ok(queue.take().await)
}

#[tauri::command]
pub(crate) async fn read_desktop_open_file(
    webview: Webview,
    queue: State<'_, OpenQueue>,
    id: Uuid,
) -> Result<tauri::ipc::Response, OpenError> {
    if webview.label() != "main" {
        return Err(OpenError::Unavailable);
    }
    let document = queue.claim(id).await?;
    tauri::async_runtime::spawn_blocking(move || read(document))
        .await
        .map_err(|_| OpenError::Unavailable)?
        .map(tauri::ipc::Response::new)
}
