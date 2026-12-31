//! One worker owns the HTTP response and file. Only small progress snapshots and
//! control messages cross the UI thread, never response bodies or COM interfaces.
mod destination;
pub(super) mod http;
#[cfg(test)]
mod tests;

use super::{emit, files, Action, Engine, Status, TRANSFERS};
use bytes::Bytes;
use destination::Destination;
use http::{Source, Stream};
use std::{
    path::PathBuf,
    time::{Duration, Instant},
};
use tauri::{async_runtime::JoinHandle, AppHandle};
use tokio::{
    io::{AsyncSeekExt, AsyncWriteExt},
    sync::mpsc,
};

const PROGRESS_INTERVAL: Duration = Duration::from_millis(250);

#[derive(Debug, thiserror::Error)]
pub(super) enum Failure {
    #[error("download connection interrupted")]
    Network,
    #[error("download response changed")]
    Mismatch,
    #[error("could not store download")]
    Storage,
    #[error("attachment check failed")]
    Security,
}

impl From<std::io::Error> for Failure {
    fn from(_: std::io::Error) -> Self {
        Self::Storage
    }
}
type Result<T> = std::result::Result<T, Failure>;

pub(super) struct Handle {
    commands: mpsc::Sender<Action>,
    pub worker: Option<JoinHandle<()>>,
}

impl Handle {
    pub(super) fn start(
        app: AppHandle,
        snapshot: &super::Snapshot,
        path: PathBuf,
        stream: Stream,
    ) -> Self {
        let (commands, receiver) = mpsc::channel(16);
        let id = snapshot.id.clone();
        let origin = snapshot.origin.clone();
        let worker = tauri::async_runtime::spawn(async move {
            let mut download = Download::new(stream, receiver);
            let report = |progress| notify(&app, id.clone(), progress);
            match download.run(path, origin, report).await {
                Ok(true) => report(download.progress(Status::Completed)),
                Ok(false) => {}
                Err(error) => {
                    eprintln!("Browser download failed: {error}");
                    report(Progress {
                        can_resume: false,
                        ..download.progress(Status::Failed)
                    });
                }
            }
        });
        Self {
            commands,
            worker: Some(worker),
        }
    }

    pub(super) fn control(&self, action: Action) -> windows::core::Result<()> {
        // Removing the entry drops the sole sender and wakes even a paused worker.
        if matches!(action, Action::Remove) {
            return Ok(());
        }
        self.commands
            .try_send(action)
            .map_err(|_| windows::Win32::Foundation::E_FAIL.into())
    }
}

struct Progress {
    status: Status,
    size: u64,
    received: u64,
    can_resume: bool,
}

fn notify(app: &AppHandle, id: String, progress: Progress) {
    let events = app.clone();
    let dispatch = app.run_on_main_thread(move || {
        let value = TRANSFERS.with_borrow_mut(|items| {
            let item = items.get_mut(&id)?;
            if !matches!(item.engine, Engine::Backend(_)) {
                return None;
            }
            let snapshot = &mut item.snapshot;
            snapshot.status = progress.status;
            snapshot.received = progress.received;
            snapshot.size = progress.size;
            snapshot.can_resume = progress.can_resume;
            snapshot.retryable = progress.status == Status::Failed && progress.can_resume;
            snapshot.sequence += 1;
            if progress.status == Status::Completed {
                files::completed(events.clone(), id, item.path.clone());
            }
            Some(snapshot.clone())
        });
        if let Some(snapshot) = value {
            emit(&events, "browser-download", snapshot);
        }
    });
    if dispatch.is_err() {
        eprintln!("Browser download receiver closed");
    }
}

struct Download {
    source: Source,
    response: Option<reqwest::Response>,
    commands: mpsc::Receiver<Action>,
    status: Status,
    received: u64,
    last_update: Instant,
}

enum Event {
    Control(Option<Action>),
    Reopened(Box<Stream>),
    Data(Option<Bytes>),
}

impl Download {
    fn new(stream: Stream, commands: mpsc::Receiver<Action>) -> Self {
        Self {
            source: stream.source,
            response: Some(stream.response),
            commands,
            status: Status::Downloading,
            received: 0,
            last_update: Instant::now(),
        }
    }

    fn progress(&self, status: Status) -> Progress {
        let completed = status == Status::Completed;
        Progress {
            status,
            size: if completed {
                self.received
            } else {
                self.source.size()
            },
            received: self.received,
            can_resume: matches!(status, Status::Paused | Status::Failed),
        }
    }

    async fn run(
        &mut self,
        path: PathBuf,
        origin: String,
        report: impl Fn(Progress),
    ) -> Result<bool> {
        let mut destination = Destination::create(path).await?;
        report(self.progress(self.status));
        match self.transfer(&mut destination, report).await {
            Ok(true) if !self.commands.is_closed() => {
                destination
                    .commit(origin, self.received, &self.commands)
                    .await
            }
            result => {
                destination.discard().await?;
                result.map(|_| false)
            }
        }
    }

    async fn transfer(
        &mut self,
        destination: &mut Destination,
        report: impl Fn(Progress),
    ) -> Result<bool> {
        loop {
            let status = match self.next().await {
                Ok(Event::Control(None)) => return Ok(false),
                Ok(Event::Control(Some(action))) => self.control(action),
                Ok(Event::Reopened(stream)) => {
                    self.reopen(destination, *stream).await?;
                    Some(Status::Downloading)
                }
                Ok(Event::Data(Some(bytes))) => self.write(destination, bytes).await?,
                Ok(Event::Data(None)) if self.source.complete(self.received) => return Ok(true),
                Ok(Event::Data(None)) | Err(Failure::Network) => Some(Status::Failed),
                Err(error) => return Err(error),
            };
            if let Some(status) = status {
                if status != Status::Downloading {
                    self.response = None;
                }
                self.status = status;
                report(self.progress(status));
                self.last_update = Instant::now();
            }
        }
    }

    async fn next(&mut self) -> Result<Event> {
        if self.status != Status::Downloading {
            return Ok(Event::Control(self.commands.recv().await));
        }
        // Only network waits are interruptible. A pause cannot split a disk write.
        tokio::select! {
            biased;
            command = self.commands.recv() => Ok(Event::Control(command)),
            result = async {
                if let Some(response) = self.response.as_mut() {
                    return response.chunk().await.map(Event::Data).map_err(|_| Failure::Network);
                }
                self.source.open(self.received).await.map(|stream| Event::Reopened(Box::new(stream)))
            } => result,
        }
    }

    fn control(&self, action: Action) -> Option<Status> {
        match action {
            Action::Pause => Some(Status::Paused),
            Action::Toggle if self.status == Status::Downloading => Some(Status::Paused),
            Action::Toggle | Action::Retry | Action::Resume => Some(Status::Downloading),
            Action::AutoRetry if self.status == Status::Failed => Some(Status::Downloading),
            _ => None,
        }
    }

    async fn reopen(&mut self, destination: &mut Destination, stream: Stream) -> Result<()> {
        if stream.offset == 0 {
            destination.file.set_len(0).await?;
            destination.file.rewind().await?;
        }
        self.received = stream.offset;
        self.source = stream.source;
        self.response = Some(stream.response);
        Ok(())
    }

    async fn write(
        &mut self,
        destination: &mut Destination,
        bytes: Bytes,
    ) -> Result<Option<Status>> {
        let next = self
            .received
            .checked_add(bytes.len() as u64)
            .ok_or(Failure::Mismatch)?;
        let size = self.source.size();
        if !self.source.accepts(next) {
            return Err(Failure::Mismatch);
        }
        destination.file.write_all(&bytes).await?;
        self.received = next;
        // The manager rounds to whole percentages. Only publication may display 100%.
        let final_percent = size > 0 && next * 200 >= size * 199;
        Ok(
            (!final_percent && self.last_update.elapsed() >= PROGRESS_INTERVAL)
                .then_some(Status::Downloading),
        )
    }
}
