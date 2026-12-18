use super::*;

// Transport ceiling for the largest configurable request. The account service enforces its current limit.
pub(crate) const MAX_MIND_MAP_JSON: usize = 4096 * 1024;
const FILES: &str = "/api/v1/mind-maps";
const INVALID: &str = "client.mindMap.invalid";
const PENDING: &str = "client.mindMap.pending";

enum MapRequest {
    Limits,
    List,
    Tree(LibraryTree),
    File(MindMapUpdate),
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct MindMapUpdate {
    revision: u64,
    device: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    document: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    have: Option<Vec<String>>,
    #[serde(rename = "fileId", skip_serializing)]
    file_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    deleted: Option<bool>,
}

impl MapRequest {
    fn parts(self) -> Result<(Method, String, Option<Value>), String> {
        let update = match self {
            Self::Limits => return Ok((Method::GET, "/sync/mind-map/limits".into(), None)),
            Self::List => return Ok((Method::GET, FILES.into(), None)),
            Self::Tree(tree) => {
                if !tree.valid(true) {
                    return Err(INVALID.into());
                }
                let payload = serde_json::to_value(tree).map_err(|_| INVALID)?;
                return Ok((Method::PUT, format!("{FILES}/tree"), Some(payload)));
            }
            Self::File(update) => update,
        };
        let path = match update.file_id.as_deref() {
            Some("main") => format!("{FILES}/main"),
            Some(id) => {
                let key = Uuid::parse_str(id).map_err(|_| INVALID)?;
                if key.is_nil() || key.to_string() != id {
                    return Err(INVALID.into());
                }
                format!("{FILES}/{key}")
            }
            None if update.name.is_none() && update.deleted.is_none() => "/sync/mind-map".into(),
            None => return Err(INVALID.into()),
        };
        let body = serde_json::to_value(update).map_err(|_| INVALID)?;
        if body.to_string().len() > MAX_MIND_MAP_JSON {
            return Err(INVALID.into());
        }
        Ok((Method::PUT, path, Some(body)))
    }
}

/// Read the active account's limits independently of unsent local edits.
#[tauri::command]
pub(crate) async fn cloud_mind_map_limits(
    app: tauri::AppHandle,
    identity: GuiCloudIdentity,
) -> Result<Value, String> {
    request_map(app, identity, MapRequest::Limits).await
}

/// Fetch the signed-in user's directory without transferring workbook contents.
#[tauri::command]
pub(crate) async fn cloud_mind_map_files(
    app: tauri::AppHandle,
    identity: GuiCloudIdentity,
) -> Result<Value, String> {
    request_map(app, identity, MapRequest::List).await
}

/// Update folder metadata without rewriting any map or its attachment inventory.
#[tauri::command]
pub(crate) async fn cloud_mind_map_tree(
    app: tauri::AppHandle,
    identity: GuiCloudIdentity,
    tree: LibraryTree,
) -> Result<Value, String> {
    request_map(app, identity, MapRequest::Tree(tree)).await
}

/// Restrict edits to a workbook belonging to the active signed-in account.
#[tauri::command]
pub(crate) async fn cloud_mind_map(
    app: tauri::AppHandle,
    identity: GuiCloudIdentity,
    request: MindMapUpdate,
) -> Result<Value, String> {
    request_map(app, identity, MapRequest::File(request)).await
}

async fn request_map(
    app: tauri::AppHandle,
    identity: GuiCloudIdentity,
    request: MapRequest,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || exchange(&app, identity, request))
        .await
        .map_err(|_| PENDING.to_owned())?
}

fn exchange(
    app: &tauri::AppHandle,
    identity: GuiCloudIdentity,
    request: MapRequest,
) -> Result<Value, String> {
    let (method, path, body) = request.parts()?;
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
        &path,
        body,
    )
    .and_then(|response| response.error_for_status()?.json())
    .map_err(|_| PENDING.into())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn file(fields: Value) -> MapRequest {
        let mut data = json!({"device":"pc", "revision": 1});
        data.as_object_mut()
            .unwrap()
            .extend(fields.as_object().unwrap().clone());
        MapRequest::File(serde_json::from_value(data).unwrap())
    }

    #[test]
    fn routes_the_directory_and_legacy_workbook_separately() {
        assert_eq!(
            MapRequest::List.parts().unwrap(),
            (Method::GET, FILES.into(), None)
        );
        assert_eq!(file(json!({})).parts().unwrap().1, "/sync/mind-map");
        let id = Uuid::new_v4();
        let (method, path, body) = file(json!({"fileId":id,"name":"Plan"})).parts().unwrap();
        assert_eq!(method, Method::PUT);
        assert_eq!(path, format!("{FILES}/{id}"));
        assert_eq!(
            body.unwrap(),
            json!({"device":"pc","revision":1,"name":"Plan"})
        );
        let main = file(json!({"fileId":"main","deleted":true}))
            .parts()
            .unwrap();
        assert_eq!(main.1, format!("{FILES}/main"));
        assert_eq!(main.2.unwrap()["deleted"], true);
    }

    #[test]
    fn only_map_placements_can_refer_to_the_original_file() {
        let folder = Uuid::new_v4();
        let mut tree = json!({
            "revision": 0,
            "folders": [{"id": folder, "title": "Plan", "parentId": ""}],
            "placements": [{"id": "main", "parentId": folder}]
        });
        let request = |value| MapRequest::Tree(serde_json::from_value(value).unwrap());
        assert_eq!(
            request(tree.clone()).parts().unwrap(),
            (
                Method::PUT,
                "/api/v1/mind-maps/tree".into(),
                Some(tree.clone())
            )
        );
        tree["placements"][0]["id"] = json!("../main");
        assert!(request(tree.clone()).parts().is_err());
        tree["folders"][0]["id"] = json!("main");
        tree["placements"] = json!([]);
        assert!(request(tree).parts().is_err());
    }

    #[test]
    fn invalid_paths_and_unscoped_file_mutations_are_never_sent() {
        for id in [
            "",
            "..",
            "main?other",
            "a/b",
            "00000000-0000-0000-0000-000000000000",
        ] {
            assert!(file(json!({"fileId":id})).parts().is_err());
        }
        assert!(file(json!({"deleted":true})).parts().is_err());
        assert!(file(json!({"name":"Plan"})).parts().is_err());
    }
}
