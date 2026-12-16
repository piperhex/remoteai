use remoteai_port_manager::{EndTarget, Owner, PortError};

fn message(error: PortError) -> String {
    match error {
        PortError::Read => "client.portManager.loadFailed",
        PortError::Changed => "client.portManager.changed",
        PortError::Denied => "client.portManager.denied",
        PortError::Unconfirmed => "client.portManager.endFailed",
    }
    .into()
}

/// Enumerate sockets on the computer hosting this app, independently of chat startup.
#[tauri::command]
pub(crate) async fn list_port_owners() -> Result<Vec<Owner>, String> {
    tauri::async_runtime::spawn_blocking(remoteai_port_manager::list)
        .await
        .map_err(|_| message(PortError::Read))?
        .map_err(message)
}

/// Only a process still owning the displayed socket may be terminated.
#[tauri::command]
pub(crate) async fn end_port_process(target: EndTarget) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || remoteai_port_manager::end(target))
        .await
        .map_err(|_| message(PortError::Unconfirmed))?
        .map_err(message)
}
