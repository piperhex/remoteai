//! Fixed, current-account lounge sockets; commands are scoped to the owning HostedStream.
use super::hosted_streams::HostedStream;
use serde::Deserialize;
use serde_json::Value;
use std::{
    collections::HashMap,
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc, Arc, Mutex, OnceLock,
    },
};
use tauri::AppHandle;

#[cfg(test)]
#[path = "hosted_lounge_tests.rs"]
mod tests;
#[path = "hosted_lounge_wire.rs"]
mod wire;
#[path = "hosted_lounge_worker.rs"]
mod worker;

const UNAVAILABLE: &str = "client.lounge.unavailable";
const MAX_WORKERS: usize = 24;
type Command = (wire::Chunk, mpsc::SyncSender<Result<(), String>>);
type Workers = Mutex<HashMap<String, mpsc::SyncSender<Command>>>;
fn workers() -> &'static Workers {
    static WORKERS: OnceLock<Workers> = OnceLock::new();
    WORKERS.get_or_init(|| Mutex::new(HashMap::new()))
}

#[derive(Clone, Copy, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
enum Endpoint {
    Messages,
    Transfers,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Open {
    identity: crate::cloud::GuiCloudIdentity,
    endpoint: Endpoint,
}

pub(super) fn supports_open(command: &str) -> bool {
    command == "hosted_lounge_open"
}
pub(super) fn supports_invoke(command: &str) -> bool {
    command == "hosted_lounge_send"
}

pub(super) fn open(
    app: AppHandle,
    command: &str,
    args: Value,
    stream: &Arc<HostedStream>,
) -> Result<Value, String> {
    if !supports_open(command) {
        return Err(UNAVAILABLE.into());
    }
    let request: Open = serde_json::from_value(args).map_err(|_| UNAVAILABLE)?;
    let base = crate::cloud::hosted_lounge_base(&app, &request.identity)?;
    let url = wire::endpoint_url(&base, request.endpoint)?;
    let id = uuid::Uuid::new_v4().to_string();
    let (sender, receiver) = mpsc::sync_channel(4);
    {
        let mut entries = workers().lock().map_err(|_| UNAVAILABLE)?;
        if entries.len() >= MAX_WORKERS {
            return Err(UNAVAILABLE.into());
        }
        entries.insert(id.clone(), sender);
    }
    if let Err(error) = stream.set_resource("lounge", id.clone()) {
        remove(&id);
        return Err(error);
    }
    let cancelled = Arc::new(AtomicBool::new(false));
    let cancel = cancelled.clone();
    stream.set_cleanup(Box::new(move || {
        cancel.store(true, Ordering::Release);
    }));
    let weak = Arc::downgrade(stream);
    let failed_id = id.clone();
    // Entries survive cancellation until dialing exits, bounding even slow DNS/handshake workers.
    let started = std::thread::Builder::new()
        .name("hosted-lounge".into())
        .spawn(move || {
            let result = worker::run(worker::Worker {
                app,
                request,
                url,
                commands: receiver,
                cancelled,
                stream: weak.clone(),
            });
            if let Some(stream) = weak.upgrade() {
                stream.close(UNAVAILABLE);
            }
            remove(&id);
            // The stream exposes only a stable public error; network details and credentials stay here.
            if result.is_err() { /* The existing lounge reconnect UI handles transport failures. */
            }
        });
    if started.is_err() {
        remove(&failed_id);
        return Err(UNAVAILABLE.into());
    }
    Ok(Value::Null)
}

fn remove(id: &str) {
    if let Ok(mut entries) = workers().lock() {
        entries.remove(id);
    }
}

pub(super) fn invoke(
    _app: AppHandle,
    command: &str,
    args: Value,
    stream: &Arc<HostedStream>,
) -> Result<Value, String> {
    if !supports_invoke(command) {
        return Err(UNAVAILABLE.into());
    }
    let id = stream.resource_id("lounge")?;
    let chunk: wire::Chunk = serde_json::from_value(args).map_err(|_| UNAVAILABLE)?;
    chunk.validate()?;
    let sender = workers()
        .lock()
        .map_err(|_| UNAVAILABLE)?
        .get(&id)
        .cloned()
        .ok_or(UNAVAILABLE)?;
    let (reply, received) = mpsc::sync_channel(1);
    sender.try_send((chunk, reply)).map_err(|_| UNAVAILABLE)?;
    received
        .recv_timeout(std::time::Duration::from_secs(30))
        .map_err(|_| UNAVAILABLE)??;
    Ok(Value::Null)
}
