use super::*;

const DIRECTORY: &str = "/api/v1/notes";
const MAX_TITLE: usize = 128;
const KEY_LENGTH: usize = 64;

#[derive(Debug, thiserror::Error)]
enum NoteError {
    #[error("client.notes.invalid")]
    Invalid,
    #[error("client.notes.offline")]
    Offline,
}

#[derive(Deserialize)]
#[serde(tag = "operation", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum NoteRequest {
    List,
    Put { id: String, change: NoteChange },
}

/// Only directory fields can cross the account API boundary.
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct NoteChange {
    revision: u64,
    title: String,
    version_key: String,
    deleted: bool,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct NoteEntry {
    id: String,
    title: String,
    version_key: String,
    revision: u64,
    modified: u64,
    deleted: bool,
}

#[derive(Deserialize, Serialize)]
#[serde(untagged)]
pub(crate) enum NoteReply {
    List { entries: Vec<NoteEntry> },
    Put { entry: NoteEntry, conflict: bool },
}

impl NoteChange {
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

impl NoteRequest {
    fn parts(self) -> Result<(Method, String, Option<Value>), NoteError> {
        let Self::Put { id, change } = self else {
            return Ok((Method::GET, DIRECTORY.into(), None));
        };
        let key = Uuid::parse_str(&id).map_err(|_| NoteError::Invalid)?;
        if key.is_nil() || key.to_string() != id || !change.valid() {
            return Err(NoteError::Invalid);
        }
        let body = serde_json::to_value(change).map_err(|_| NoteError::Invalid)?;
        Ok((Method::PUT, format!("{DIRECTORY}/{key}"), Some(body)))
    }
}

#[tauri::command]
pub(crate) async fn cloud_note_directory(
    app: tauri::AppHandle,
    identity: GuiCloudIdentity,
    request: NoteRequest,
) -> Result<NoteReply, String> {
    tauri::async_runtime::spawn_blocking(move || exchange(&app, identity, request))
        .await
        .map_err(|_| NoteError::Offline.to_string())?
        .map_err(|error| error.to_string())
}

fn exchange(
    app: &tauri::AppHandle,
    identity: GuiCloudIdentity,
    request: NoteRequest,
) -> Result<NoteReply, NoteError> {
    let (method, path, body) = request.parts()?;
    let (mut settings, mut credentials) = cloud_snapshot(app).map_err(|_| NoteError::Offline)?;
    if base_url(&settings).ok() != Some(identity.base_url.as_str())
        || settings.cloud_user_id.as_deref() != Some(&identity.user_id)
        || !cloud_state(&settings, &credentials).authenticated
    {
        return Err(NoteError::Offline);
    }
    cloud_request(
        app,
        &api_client().map_err(|_| NoteError::Offline)?,
        &mut settings,
        &mut credentials,
        method,
        &path,
        body,
    )
    .and_then(|response| response.error_for_status()?.json())
    .map_err(|_| NoteError::Offline)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn note_directory_has_no_body_transport() {
        let id = Uuid::new_v4().to_string();
        let change =
            json!({"revision": 0, "title": "Plan", "versionKey": "a".repeat(64), "deleted": false});
        let mut raw = json!({"operation": "put", "id": id, "change": change});
        let parse = |data| serde_json::from_value::<NoteRequest>(data);
        let parts = parse(raw.clone()).unwrap().parts().unwrap();
        assert_eq!(
            parts,
            (Method::PUT, format!("/api/v1/notes/{id}"), Some(change))
        );
        assert_eq!(
            NoteRequest::List.parts().unwrap(),
            (Method::GET, DIRECTORY.into(), None)
        );
        raw["id"] = json!("../notes");
        assert!(parse(raw.clone()).unwrap().parts().is_err());
        raw["id"] = json!(id);
        raw["change"]["title"] = json!("two\nlines");
        assert!(parse(raw.clone()).unwrap().parts().is_err());
        raw["change"]["markdown"] = json!("private");
        assert!(parse(raw).is_err());
    }
}
