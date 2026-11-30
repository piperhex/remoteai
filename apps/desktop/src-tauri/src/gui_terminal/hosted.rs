//! Service access for the authenticated hosted HTTP boundary, running on its request worker.
use super::{
    types::{OpenTerminal, TerminalEvent, TerminalRequest},
    TerminalState,
};
use serde_json::Value;
use std::sync::Arc;
use tauri::{ipc::Channel, AppHandle, Manager};

pub(crate) fn open(
    app: &AppHandle,
    request: Value,
    channel: Channel<TerminalEvent>,
) -> Result<Value, String> {
    let request: OpenTerminal =
        serde_json::from_value(request).map_err(|_| "client.ssh.connectionFailed".to_owned())?;
    let state = app.state::<Arc<TerminalState>>().inner().clone();
    let result = state
        .open(request, Arc::new(move |event| channel.send(event).is_ok()))
        .map_err(|error| error.to_string())?;
    serde_json::to_value(result).map_err(|_| "client.ssh.connectionFailed".to_owned())
}

pub(crate) fn command(app: &AppHandle, request: Value) -> Result<Value, String> {
    let request: TerminalRequest =
        serde_json::from_value(request).map_err(|_| "client.ssh.closed".to_owned())?;
    app.state::<Arc<TerminalState>>()
        .perform(request)
        .map_err(|error| error.to_string())?;
    Ok(Value::Null)
}

pub(crate) fn close(app: &AppHandle, id: String) {
    if let Err(error) = app.state::<Arc<TerminalState>>().close(&id) {
        eprintln!("hosted terminal cleanup failed: {error}");
    }
    let links = app.state::<Arc<super::links::LinkState>>().inner().clone();
    if let Err(error) =
        tauri::async_runtime::block_on(links.perform(super::links::LinkRequest::Stop { scope: id }))
    {
        eprintln!("hosted terminal link cleanup failed: {error}");
    }
}

#[cfg(all(test, windows))]
pub(crate) fn shutdown(app: &AppHandle) {
    app.state::<Arc<TerminalState>>().shutdown();
}
