use super::*;

const NOTES: &str = "/api/v1/notes";
const BOARDS: &str = "/api/v1/boards";
const MAX_TITLE: usize = 128;
const KEY_LENGTH: usize = 64;

#[derive(Debug, thiserror::Error)]
enum ReplicaError {
    #[error("invalid directory request")]
    Invalid,
    #[error("directory unavailable")]
    Offline,
}

#[derive(Deserialize)]
#[serde(tag = "operation", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum ReplicaRequest {
    List,
    Put { id: String, change: ReplicaChange },
}

/// Only directory fields can cross the account API boundary.
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ReplicaChange {
    revision: u64,
    title: String,
    version_key: String,
    deleted: bool,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ReplicaEntry {
    id: String,
    title: String,
    version_key: String,
    revision: u64,
    modified: u64,
    deleted: bool,
}

#[derive(Deserialize, Serialize)]
#[serde(untagged)]
pub(crate) enum ReplicaReply {
    List { entries: Vec<ReplicaEntry> },
    Put { entry: ReplicaEntry, conflict: bool },
}

impl ReplicaChange {
    fn valid(&self) -> bool {
        if self.deleted {
            return self.title.is_empty() && self.version_key.is_empty();
        }
        !self.title.is_empty()
            && self.title.trim() == self.title
            && self.title.chars().count() <= MAX_TITLE
            && !self.title.chars().any(char::is_control)
            && self.version_key.len() == KEY_LENGTH
            && self
                .version_key
                .bytes()
                .all(|c| matches!(c, b'0'..=b'9' | b'a'..=b'f'))
    }
}

impl ReplicaRequest {
    fn parts(self, directory: &str) -> Result<(Method, String, Option<Value>), ReplicaError> {
        let Self::Put { id, change } = self else {
            return Ok((Method::GET, directory.into(), None));
        };
        let key = Uuid::parse_str(&id).map_err(|_| ReplicaError::Invalid)?;
        if key.is_nil() || key.to_string() != id || !change.valid() {
            return Err(ReplicaError::Invalid);
        }
        let body = serde_json::to_value(change).map_err(|_| ReplicaError::Invalid)?;
        Ok((Method::PUT, format!("{directory}/{key}"), Some(body)))
    }
}

#[tauri::command]
pub(crate) async fn cloud_note_directory(
    app: tauri::AppHandle,
    identity: GuiCloudIdentity,
    request: ReplicaRequest,
) -> Result<ReplicaReply, String> {
    request_directory(app, identity, request, NOTES).await
}

#[tauri::command]
pub(crate) async fn cloud_board_directory(
    app: tauri::AppHandle,
    identity: GuiCloudIdentity,
    request: ReplicaRequest,
) -> Result<ReplicaReply, String> {
    request_directory(app, identity, request, BOARDS).await
}

async fn request_directory(
    app: tauri::AppHandle,
    identity: GuiCloudIdentity,
    request: ReplicaRequest,
    directory: &'static str,
) -> Result<ReplicaReply, String> {
    let (invalid, offline) = match directory {
        BOARDS => ("client.boards.invalid", "client.boards.offline"),
        _ => ("client.notes.invalid", "client.notes.offline"),
    };
    tauri::async_runtime::spawn_blocking(move || exchange(&app, identity, request, directory))
        .await
        .map_err(|_| offline.to_string())?
        .map_err(|error| match error {
            ReplicaError::Invalid => invalid.to_string(),
            ReplicaError::Offline => offline.to_string(),
        })
}

fn exchange(
    app: &tauri::AppHandle,
    identity: GuiCloudIdentity,
    request: ReplicaRequest,
    directory: &str,
) -> Result<ReplicaReply, ReplicaError> {
    let (method, path, body) = request.parts(directory)?;
    let (mut settings, mut credentials) = cloud_snapshot(app).map_err(|_| ReplicaError::Offline)?;
    if base_url(&settings).ok() != Some(identity.base_url.as_str())
        || settings.cloud_user_id.as_deref() != Some(&identity.user_id)
        || !cloud_state(&settings, &credentials).authenticated
    {
        return Err(ReplicaError::Offline);
    }
    cloud_request(
        app,
        &api_client().map_err(|_| ReplicaError::Offline)?,
        &mut settings,
        &mut credentials,
        method,
        &path,
        body,
    )
    .and_then(|response| response.error_for_status()?.json())
    .map_err(|_| ReplicaError::Offline)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn board_and_note_directories_have_no_body_transport() {
        check_directory(BOARDS, "/api/v1/boards");
        check_directory(NOTES, "/api/v1/notes");
    }

    fn check_directory(directory: &str, expected: &str) {
        let id = Uuid::new_v4().to_string();
        let change =
            json!({"revision": 0, "title": "Plan", "versionKey": "a".repeat(64), "deleted": false});
        let mut raw = json!({"operation": "put", "id": id, "change": change});
        let parse = |data| serde_json::from_value::<ReplicaRequest>(data);
        let parts = parse(raw.clone()).unwrap().parts(directory).unwrap();
        assert_eq!(
            parts,
            (Method::PUT, format!("{expected}/{id}"), Some(change))
        );
        assert_eq!(
            ReplicaRequest::List.parts(directory).unwrap(),
            (Method::GET, expected.into(), None)
        );
        for field in ["scene", "files", "elements", "appState", "salt", "markdown"] {
            let mut input = raw.clone();
            input["change"][field] = json!("private");
            assert!(parse(input).is_err());
        }
        raw["id"] = json!("../notes");
        assert!(parse(raw.clone()).unwrap().parts(directory).is_err());
        raw["id"] = json!(id);
        raw["change"]["title"] = json!("two\nlines");
        assert!(parse(raw.clone()).unwrap().parts(directory).is_err());
        raw["path"] = json!("/api/v1/notes");
        assert!(parse(raw).is_err());
    }
}
