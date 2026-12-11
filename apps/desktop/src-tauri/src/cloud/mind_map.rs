use super::*;

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct MindMapUpdate {
    revision: u64,
    device: String,
    document: Option<Value>,
    have: Option<Vec<String>>,
}

/// The fixed endpoint scopes document updates to the active signed-in account.
#[tauri::command]
pub(crate) async fn cloud_mind_map(
    app: tauri::AppHandle,
    identity: GuiCloudIdentity,
    request: MindMapUpdate,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || exchange(&app, identity, request))
        .await
        .map_err(|_| "client.mindMap.pending".to_owned())?
}

fn exchange(
    app: &tauri::AppHandle,
    identity: GuiCloudIdentity,
    request: MindMapUpdate,
) -> Result<Value, String> {
    const INVALID: &str = "client.mindMap.invalid";
    const PENDING: &str = "client.mindMap.pending";
    let body = serde_json::to_value(request).map_err(|_| INVALID)?;
    if body.to_string().len() > 512 * 1024 {
        return Err(INVALID.into());
    }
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
        Method::PUT,
        "/sync/mind-map",
        Some(body),
    )
    .and_then(|response| response.error_for_status()?.json())
    .map_err(|_| PENDING.into())
}
