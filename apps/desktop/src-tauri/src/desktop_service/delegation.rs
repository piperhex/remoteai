//! Desktop IPC can use the privileged worker; the remote viewer keeps its existing signaling and media connection.
use super::{control, ServiceError};
use serde::de::DeserializeOwned;
use serde_json::{json, Value};

const PREFIX: &str = "service:";
pub(crate) fn delegated(id: &str) -> bool {
    id.starts_with(PREFIX)
}
fn identifier(id: &str) -> std::result::Result<&str, String> {
    id.strip_prefix(PREFIX)
        .filter(|id| uuid::Uuid::parse_str(id).is_ok())
        .ok_or_else(|| ServiceError::Invalid.to_string())
}
pub(crate) async fn open(
    display_id: Option<String>,
    expires_at: Option<u64>,
    capture_group: Option<String>,
) -> std::result::Result<Option<crate::remote_desktop::displays::Opened>, String> {
    // An optional service-manager restriction must not remove the existing user-session desktop path.
    if expires_at.is_none() || !control::running().await.unwrap_or(false) {
        return Ok(None);
    }
    let value = control::desktop(
        "remote_desktop_open",
        json!({"displayId":display_id,"expiresAt":expires_at,"captureGroup":capture_group}),
    )
    .await
    .map_err(|error| error.to_string())?;
    let mut opened: crate::remote_desktop::displays::Opened =
        serde_json::from_value(value).map_err(|_| ServiceError::Invalid.to_string())?;
    opened.id = format!("{PREFIX}{}", opened.id);
    Ok(Some(opened))
}
/// Extension requests require an updated worker. Never downgrade to a regular desktop open.
pub(crate) async fn extend(
    mode: crate::remote_desktop::extension::Mode,
    expires_at: u64,
) -> std::result::Result<crate::remote_desktop::displays::Opened, String> {
    const UNSUPPORTED: &str = "client.tabletDisplay.unsupported";
    if !control::running().await.unwrap_or(false) {
        return Err(UNSUPPORTED.into());
    }
    let value = control::desktop(
        "remote_desktop_extend",
        json!({"mode":mode, "expiresAt":expires_at}),
    )
    .await
    .map_err(|error| match error {
        ServiceError::Remote(key) if key.starts_with("client.tabletDisplay.") => key,
        _ => UNSUPPORTED.into(),
    })?;
    let mut opened: crate::remote_desktop::displays::Opened =
        serde_json::from_value(value).map_err(|_| UNSUPPORTED.to_string())?;
    opened.id = format!("{PREFIX}{}", opened.id);
    Ok(opened)
}

pub(crate) async fn call<T: DeserializeOwned>(
    command: &str,
    id: &str,
    mut args: Value,
) -> std::result::Result<T, String> {
    let id = identifier(id)?;
    if let Some(request) = args.get_mut("request") {
        request["id"] = id.into();
    } else {
        args["id"] = id.into();
    }
    serde_json::from_value(
        control::desktop(command, args)
            .await
            .map_err(|error| error.to_string())?,
    )
    .map_err(|_| ServiceError::Invalid.to_string())
}
