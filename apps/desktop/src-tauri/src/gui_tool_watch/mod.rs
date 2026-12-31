//! Per-view read subscriptions for the desktop host. Only one sample per watch can be
//! active at a time. A hosted tab owns its own cursors, output and cancellation token.
mod browser;
mod details;
pub(crate) use details::tool_event;
mod read;
mod status;
mod terminal;
#[cfg(test)]
mod tests;

use crate::codex_gui::web::{self, Observer};
use serde::Serialize;
use serde_json::Value;
use std::{collections::HashMap, future::Future, sync::Arc, time::Duration};
use tauri::{AppHandle, Manager};
use tokio::sync::{Mutex, Semaphore};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

const CLOSED: &str = "client.hostedStream.closed";
const MAX_PER_VIEW: usize = 32;
const MAX_TOTAL: usize = 256;
const MAX_INPUT: usize = 160 * 1024;
const MAX_ACTIVE_READS: usize = 12;
const EVENT: &str = "gui-tool-updated";

#[derive(Clone)]
enum Source {
    Core(read::Read),
    Status(Value),
    Terminal(Value),
}

impl Source {
    fn parse(input: Value, hosted: bool) -> Result<Self, String> {
        if serde_json::to_vec(&input).map_err(|_| CLOSED)?.len() > MAX_INPUT {
            return Err(CLOSED.to_owned());
        }
        if let Some(read) = read::parse(&input) {
            return Ok(Self::Core(read));
        }
        if status::supports(&input) && (!hosted || status::hosted_allowed(&input)) {
            return Ok(Self::Status(input));
        }
        if terminal::supports(&input) && (!hosted || input["operation"] != "guiLocalSshMonitor") {
            return Ok(Self::Terminal(input));
        }
        Err(CLOSED.to_owned())
    }

    async fn read(&self, app: &AppHandle) -> Result<Value, String> {
        match self {
            Self::Core(read) => read.read(app).await,
            Self::Status(input) => status::read(app, input).await,
            Self::Terminal(input) => terminal::read(app, input).await,
        }
    }

    fn advance(&mut self, data: &Value) -> Option<Duration> {
        match self {
            Self::Core(read) => Some(read.period(data)),
            Self::Status(input)
                if (input["operation"] == "remoteDesktopPrivacy" && data["pending"] != true)
                    || (input["operation"] == "remoteDesktopStatus" && data["closed"] == true) =>
            {
                None
            }
            Self::Status(input) => Some(status::period(input)),
            Self::Terminal(input) => {
                if !terminal::advance(input, data) {
                    return None;
                }
                if data["events"]
                    .as_array()
                    .is_some_and(|events| !events.is_empty())
                {
                    return Some(Duration::ZERO);
                }
                Some(terminal::period(input))
            }
        }
    }
}

type Key = (Option<String>, String);

struct Lease {
    stop: CancellationToken,
    id: Uuid,
}

impl Drop for Lease {
    fn drop(&mut self) {
        self.stop.cancel();
    }
}

pub(crate) struct Registry {
    watches: Mutex<HashMap<Key, Lease>>,
    reads: Arc<Semaphore>,
    details: details::Interests,
}

impl Default for Registry {
    fn default() -> Self {
        Self {
            watches: Mutex::default(),
            reads: Arc::new(Semaphore::new(MAX_ACTIVE_READS)),
            details: details::Interests::default(),
        }
    }
}

impl Registry {
    async fn start(&self, key: Key) -> Result<(CancellationToken, Uuid), String> {
        let mut watches = self.watches.lock().await;
        if !watches.contains_key(&key)
            && (watches.len() >= MAX_TOTAL
                || watches.keys().filter(|(owner, _)| owner == &key.0).count() >= MAX_PER_VIEW)
        {
            return Err(CLOSED.to_owned());
        }
        let stop = CancellationToken::new();
        let id = Uuid::new_v4();
        watches.insert(
            key,
            Lease {
                stop: stop.clone(),
                id,
            },
        );
        Ok((stop, id))
    }

    async fn finish(&self, key: &Key, id: Uuid) {
        let mut watches = self.watches.lock().await;
        if watches.get(key).is_some_and(|lease| lease.id == id) {
            watches.remove(key);
        }
    }

    async fn sample(
        &self,
        read: impl Future<Output = Result<Value, String>> + Send + 'static,
    ) -> Result<Value, String> {
        // A queued read can be cancelled. Once admitted, its blocking work can outlive the
        // watch, so the task awaiting that work must own the permit and only return data.
        let slot = self
            .reads
            .clone()
            .acquire_owned()
            .await
            .map_err(|_| CLOSED)?;
        tokio::spawn(async move {
            let _slot = slot;
            read.await
        })
        .await
        .map_err(|_| CLOSED.to_owned())?
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Update<'a> {
    watch_id: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    data: Option<&'a Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    unavailable: Option<bool>,
}

struct Watch {
    app: AppHandle,
    observer: Observer,
    source: Source,
    key: Key,
    stop: CancellationToken,
}

impl Watch {
    async fn sample(&self, registry: &Registry) -> Result<Value, String> {
        let app = self.app.clone();
        let source = self.source.clone();
        registry
            .sample(async move { source.read(&app).await })
            .await
    }

    fn send(&self, data: Option<&Value>) -> bool {
        if self.stop.is_cancelled() {
            return false;
        }
        let update = Update {
            watch_id: &self.key.1,
            data,
            unavailable: data.is_none().then_some(true),
        };
        self.observer.send(&self.app, EVENT, update).is_ok()
    }

    async fn run(mut self) {
        if let Source::Core(read::Read::GuiGitWorkflowV1 {
            tool: read::Tool::Sync,
            request: read::Workflow::ProjectStatus { job },
            ..
        }) = &self.source
        {
            self.app
                .state::<crate::codex_gui::git::GitState>()
                .watch_project(job, |data| self.send(Some(data)))
                .await;
            return;
        }
        if let Source::Core(read::Read::GuiArchiveProgress {
            transfer_id,
            preparation_id,
        }) = &self.source
        {
            let completed = crate::codex_gui::file_stream::watch_archive(
                &self.app,
                transfer_id,
                preparation_id,
                |data| self.send(Some(data)),
            )
            .await;
            if !completed {
                self.send(None);
            }
            return;
        }
        let registry = self.app.state::<Arc<Registry>>();
        if let Source::Core(read::Read::ToolDetails {
            thread_id,
            turn_id,
            item_id,
        }) = &self.source
        {
            let updates = registry.details.observe(thread_id, turn_id, item_id);
            details::push(&self, &registry, updates).await;
            return;
        }
        let mut previous = None;
        loop {
            let data = self.sample(&registry).await.ok();
            if (data.is_none() || data != previous) && !self.send(data.as_ref()) {
                break;
            }
            let Some(delay) = data.as_ref().and_then(|data| self.source.advance(data)) else {
                break;
            };
            previous = data;
            if delay.is_zero() {
                tokio::task::yield_now().await;
            } else {
                tokio::time::sleep(delay).await;
            }
        }
    }
}

fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 80
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
}

#[tauri::command]
pub(crate) async fn set_gui_tool_watch(
    webview: tauri::Webview,
    watch_id: String,
    input: Option<Value>,
) -> Result<(), String> {
    if webview.label() != "main" || webview.window().label() != "main" {
        return Err(CLOSED.to_owned());
    }
    subscribe(webview.app_handle().clone(), watch_id, input, None).await
}

pub(crate) async fn subscribe(
    app: AppHandle,
    watch_id: String,
    input: Option<Value>,
    connection_id: Option<String>,
) -> Result<(), String> {
    if !valid_id(&watch_id) {
        return Err(CLOSED.to_owned());
    }
    let handle = app.clone();
    let (observer, source) = tauri::async_runtime::spawn_blocking(move || {
        let observer = web::observer(&handle, connection_id.as_deref())?;
        let source = input
            .map(|value| Source::parse(value, connection_id.is_some()))
            .transpose()?;
        Ok::<_, String>((observer, source))
    })
    .await
    .map_err(|_| CLOSED)??;
    let key = (observer.connection_id(), watch_id);
    let registry = app.state::<Arc<Registry>>().inner().clone();
    let Some(source) = source else {
        registry.watches.lock().await.remove(&key);
        return Ok(());
    };
    let (stop, id) = registry.start(key.clone()).await?;
    let watch = Watch {
        app,
        observer: observer.clone(),
        source,
        key: key.clone(),
        stop: stop.clone(),
    };
    tauri::async_runtime::spawn(async move {
        run_until_cancelled(stop, observer.cancelled(), watch.run()).await;
        registry.finish(&key, id).await;
    });
    Ok(())
}

async fn run_until_cancelled(
    stop: CancellationToken,
    disconnected: impl Future<Output = ()>,
    watch: impl Future<Output = ()>,
) {
    tokio::select! {
        biased;
        _ = stop.cancelled() => {}
        _ = disconnected => {}
        _ = watch => {}
    }
}
