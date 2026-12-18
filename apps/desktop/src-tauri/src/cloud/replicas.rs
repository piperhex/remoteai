use super::*;

const NOTES: &str = "/api/v1/notes";
const BOARDS: &str = "/api/v1/boards";
const WORKBOOKS: &str = "/api/v1/workbooks";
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
    PutTree { tree: LibraryTree },
}

/// Folder placement is independent of file revisions and local view preferences.
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct LibraryTree {
    revision: u64,
    folders: Vec<LibraryFolder>,
    placements: Vec<FilePlacement>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct LibraryFolder {
    id: String,
    parent_id: String,
    title: String,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct FilePlacement {
    id: String,
    parent_id: String,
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
    List {
        entries: Vec<ReplicaEntry>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        tree: Option<LibraryTree>,
    },
    Put {
        entry: ReplicaEntry,
        conflict: bool,
    },
    Tree {
        tree: LibraryTree,
        conflict: bool,
    },
}

fn valid_id(id: &str) -> bool {
    Uuid::parse_str(id).is_ok_and(|key| !key.is_nil() && key.to_string() == id)
}

fn valid_title(title: &str) -> bool {
    !title.is_empty()
        && title.trim() == title
        && title.chars().count() <= MAX_TITLE
        && !title.chars().any(char::is_control)
}

impl LibraryTree {
    pub(super) fn valid(&self, allow_original_map: bool) -> bool {
        let mut ids = std::collections::HashSet::new();
        self.folders.iter().all(|folder| {
            valid_id(&folder.id)
                && ids.insert(&folder.id)
                && valid_title(&folder.title)
                && (folder.parent_id.is_empty() || valid_id(&folder.parent_id))
        }) && self.placements.iter().all(|item| {
            (valid_id(&item.id) || (allow_original_map && item.id == "main"))
                && ids.insert(&item.id)
                && valid_id(&item.parent_id)
        })
    }
}

impl ReplicaChange {
    fn valid(&self) -> bool {
        if self.deleted {
            return self.title.is_empty() && self.version_key.is_empty();
        }
        valid_title(&self.title)
            && self.version_key.len() == KEY_LENGTH
            && self
                .version_key
                .bytes()
                .all(|c| matches!(c, b'0'..=b'9' | b'a'..=b'f'))
    }
}

impl ReplicaRequest {
    fn parts(self, directory: &str) -> Result<(Method, String, Option<Value>), ReplicaError> {
        let (path, body) = match self {
            Self::List => return Ok((Method::GET, directory.into(), None)),
            Self::Put { id, change } if valid_id(&id) && change.valid() => {
                (format!("{directory}/{id}"), serde_json::to_value(change))
            }
            Self::PutTree { tree }
                if matches!(directory, NOTES | BOARDS | WORKBOOKS) && tree.valid(false) =>
            {
                (format!("{directory}/tree"), serde_json::to_value(tree))
            }
            _ => return Err(ReplicaError::Invalid),
        };
        let body = body.map_err(|_| ReplicaError::Invalid)?;
        Ok((Method::PUT, path, Some(body)))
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

/// Exchange directory metadata only. Workbooks travel on the encrypted device connection.
#[tauri::command]
pub(crate) async fn cloud_workbook_directory(
    app: tauri::AppHandle,
    identity: GuiCloudIdentity,
    request: ReplicaRequest,
) -> Result<ReplicaReply, String> {
    request_directory(app, identity, request, WORKBOOKS).await
}

async fn request_directory(
    app: tauri::AppHandle,
    identity: GuiCloudIdentity,
    request: ReplicaRequest,
    directory: &'static str,
) -> Result<ReplicaReply, String> {
    let (invalid, offline) = match directory {
        BOARDS => ("client.boards.invalid", "client.boards.offline"),
        WORKBOOKS => ("client.workbooks.invalid", "client.workbooks.offline"),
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
    fn library_paths_accept_only_folder_metadata_and_legacy_lists_still_decode() {
        let parent = Uuid::new_v4().to_string();
        let tree = json!({
            "revision": 0,
            "folders": [{"id":parent,"title":"Trip","parentId":""}],
            "placements": [{"id":Uuid::new_v4().to_string(),"parentId":parent}]
        });
        let request = || json!({"operation": "putTree", "tree":tree});
        let parse = |data| serde_json::from_value::<ReplicaRequest>(data);
        for directory in [NOTES, BOARDS, WORKBOOKS] {
            assert_eq!(
                parse(request()).unwrap().parts(directory).unwrap(),
                (Method::PUT, format!("{directory}/tree"), Some(tree.clone()))
            );
            let mut invalid = request();
            invalid["tree"]["placements"][0]["id"] = json!("main");
            assert!(parse(invalid).unwrap().parts(directory).is_err());
        }
        for field in ["expanded", "body", "markdown", "salt"] {
            let mut raw = request();
            raw["tree"]["folders"][0][field] = json!("private");
            assert!(parse(raw).is_err());
        }
        let mut raw = request();
        raw["tree"]["placements"][0]["parentId"] = json!("../notes");
        assert!(parse(raw).unwrap().parts(NOTES).is_err());
        for reply in [
            json!({"entries":[]}),
            json!({"entries":[],"tree":tree}),
            json!({"tree":tree,"conflict":false}),
        ] {
            let parsed = serde_json::from_value::<ReplicaReply>(reply.clone()).unwrap();
            assert_eq!(serde_json::to_value(parsed).unwrap(), reply);
        }
    }

    #[test]
    fn document_directories_have_no_body_transport() {
        check_directory(WORKBOOKS, "/api/v1/workbooks");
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
        for field in [
            "scene", "files", "elements", "appState", "salt", "markdown", "bytes", "sheet",
        ] {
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
