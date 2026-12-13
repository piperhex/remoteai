use super::*;

// Transport ceiling for the largest configurable request. The account service enforces its current limit.
pub(crate) const MAX_MIND_MAP_JSON: usize = 4096 * 1024;

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct MindMapUpdate {
    revision: u64,
    device: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    document: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    have: Option<Vec<String>>,
}

/// Read the active account's limits independently of unsent local edits.
#[tauri::command]
pub(crate) async fn cloud_mind_map_limits(
    app: tauri::AppHandle,
    identity: GuiCloudIdentity,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || exchange(&app, identity, None))
        .await
        .map_err(|_| "client.mindMap.pending".to_owned())?
}

/// The fixed endpoint scopes document updates to the active signed-in account.
#[tauri::command]
pub(crate) async fn cloud_mind_map(
    app: tauri::AppHandle,
    identity: GuiCloudIdentity,
    request: MindMapUpdate,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || exchange(&app, identity, Some(request)))
        .await
        .map_err(|_| "client.mindMap.pending".to_owned())?
}

fn exchange(
    app: &tauri::AppHandle,
    identity: GuiCloudIdentity,
    request: Option<MindMapUpdate>,
) -> Result<Value, String> {
    const INVALID: &str = "client.mindMap.invalid";
    const PENDING: &str = "client.mindMap.pending";
    let (method, path, body) = if let Some(update) = request {
        let body = serde_json::to_value(update).map_err(|_| INVALID)?;
        if body.to_string().len() > MAX_MIND_MAP_JSON {
            return Err(INVALID.into());
        }
        (Method::PUT, "/sync/mind-map", Some(body))
    } else {
        (Method::GET, "/sync/mind-map/limits", None)
    };
    let (mut settings, mut credentials) = cloud_snapshot(app).map_err(|_| PENDING)?;
    if base_url(&settings).ok() != Some(identity.base_url.as_str())
        || settings.cloud_user_id.as_deref() != Some(&identity.user_id)
        || !cloud_state(&settings, &credentials).authenticated
    {
        return Err(PENDING.into());
    }
    cloud_request(
        app,
        &api_client().map_err(|_| PENDING)?,
        &mut settings,
        &mut credentials,
        method,
        path,
        body,
    )
    .and_then(|response| response.error_for_status()?.json())
    .map_err(|_| PENDING.into())
}
