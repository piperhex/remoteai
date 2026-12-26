//! Remote desktop alone can select the separately authorized recorder. Computer Use stays host-owned.
#[cfg(target_os = "macos")]
use super::macos::capture_service;
use crate::computer_use::{
    permissions::{self, Permission, Permissions},
    ComputerError,
};

pub(super) fn status() -> super::Result<Option<Permissions>> {
    #[cfg(target_os = "macos")]
    if capture_service::selected() {
        return Ok(Some(permissions::recorder_status(
            capture_service::status()?
        )));
    }
    Ok(permissions::status())
}

pub(super) fn request_access(permission: Permission) -> Result<(), ComputerError> {
    #[cfg(target_os = "macos")]
    if permission == Permission::ScreenRecording && capture_service::selected() {
        capture_service::request().map_err(|_| ComputerError::Permissions)?;
        return permissions::open_screen_settings();
    }
    permissions::request(permission)
}

fn repair(permission: Permission) -> Result<permissions::RepairResult, ComputerError> {
    #[cfg(target_os = "macos")]
    if permission == Permission::ScreenRecording && capture_service::selected() {
        return permissions::repair_recorder(|| request_access(permission));
    }
    permissions::repair(permission)
}

/// Repair is local-only; it is deliberately absent from the remote desktop RPC.
#[tauri::command]
pub(crate) async fn remote_desktop_repair_system_permission(
    window: tauri::Webview,
    permission: Permission,
) -> std::result::Result<permissions::RepairResult, String> {
    if window.label() != "main" {
        return Err(super::safe_error(super::DesktopError::Denied));
    }
    tauri::async_runtime::spawn_blocking(move || repair(permission))
        .await
        .map_err(|_| super::safe_error(super::DesktopError::Platform))?
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub(crate) async fn remote_desktop_system_permissions(
    window: tauri::Webview,
    request: Option<Permission>,
) -> std::result::Result<Option<Permissions>, String> {
    if window.label() != "main" {
        return Err(super::safe_error(super::DesktopError::Denied));
    }
    tauri::async_runtime::spawn_blocking(move || {
        if let Some(request) = request {
            request_access(request).map_err(|error| error.to_string())?;
        }
        status().map_err(super::safe_error)
    })
    .await
    .map_err(|_| super::safe_error(super::DesktopError::Platform))?
}
