//! Project headings come from the saved desktop catalog and the complete local membership index.
use super::{validate_project, Error, Result};
use crate::codex_gui::{group_members, platform::comparable_path, workspaces};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    path::Path,
    time::Duration,
};
use tauri::{AppHandle, Emitter, Listener};
use tokio::sync::oneshot;
use uuid::Uuid;

const PAGE_SIZE: usize = 50;
const MAX_SEARCH: usize = 512;
const MAX_PREFERENCES: usize = 100_000;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Catalog {
    projects: Vec<Project>,
    project_overrides: HashMap<String, String>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Project {
    name: String,
    cwd: String,
}

// Only the main window owns saved names, pinned folders and removals. A unique reply listener
// prevents two concurrent readers from consuming each other's result. Never send a webhook key to JS.
async fn preferences(app: &AppHandle) -> Result<String> {
    let id = Uuid::new_v4();
    let (send, receive) = oneshot::channel();
    let listener = app.once(format!("webhook-projects-{id}"), move |event| {
        // The caller may have timed out or closed the socket.
        let _ = send.send(event.payload().to_owned());
    });
    let response = if app.emit_to("main", "webhook-projects", id).is_ok() {
        tokio::time::timeout(Duration::from_secs(5), receive)
            .await
            .ok()
            .and_then(std::result::Result::ok)
    } else {
        None
    };
    app.unlisten(listener);
    response.ok_or(Error::Unavailable)
}

pub(super) async fn list(
    app: &AppHandle,
    search: Option<String>,
    cursor: Option<String>,
) -> Result<Value> {
    let search = search.unwrap_or_default();
    if search.len() > MAX_SEARCH || search.contains('\0') {
        return Err(Error::Invalid);
    }
    let offset = cursor
        .as_deref()
        .unwrap_or("0")
        .parse::<u32>()
        .map_err(|_| Error::Invalid)?;
    let raw = preferences(app).await?;
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let catalog: Catalog = serde_json::from_str(&raw)?;
        let home = crate::codex_home::gui_home(&app).map_err(|_| Error::Unavailable)?;
        let root = workspaces::prepare_root(&app)?;
        page(&home, &root, catalog, (&search, offset as usize))
    })
    .await
    .map_err(|_| Error::Unavailable)?
}

fn page(home: &Path, root: &Path, catalog: Catalog, query: (&str, usize)) -> Result<Value> {
    if catalog.projects.len() > MAX_PREFERENCES || catalog.project_overrides.len() > MAX_PREFERENCES
    {
        return Err(Error::Invalid);
    }
    let (search, offset) = query;
    let search = search.trim().to_lowercase();
    let paths = group_members::index::project_paths(home, root, catalog.project_overrides)
        .map_err(|_| Error::Unavailable)?;
    let root = comparable_path(&root.to_string_lossy());
    let mut known = HashSet::new();
    let indexed = paths.map(|cwd| Project {
        name: String::new(),
        cwd,
    });
    let mut projects: Vec<_> = catalog
        .projects
        .into_iter()
        .chain(indexed)
        .filter_map(|project| visible(project, &root, &mut known))
        .filter(|p| {
            p.name.to_lowercase().contains(&search) || p.cwd.to_lowercase().contains(&search)
        })
        .skip(offset)
        .take(PAGE_SIZE + 1)
        .collect();
    let next = (projects.len() > PAGE_SIZE).then(|| (offset + PAGE_SIZE).to_string());
    projects.truncate(PAGE_SIZE);
    Ok(json!({"projects":projects,"nextCursor":next}))
}

fn visible(mut project: Project, root: &str, known: &mut HashSet<String>) -> Option<Project> {
    if let Some(path) = workspaces::project_path_override(&project.cwd, root) {
        project.cwd = path;
    }
    let cwd = &project.cwd;
    if validate_project(Some(cwd)).is_err()
        || cwd.chars().count() > 4096
        || !known.insert(comparable_path(cwd))
    {
        return None;
    }
    if project.name.trim().is_empty() || project.name.chars().any(char::is_control) {
        project.name = Path::new(cwd)
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or(cwd)
            .to_owned();
    }
    project.name = project.name.chars().take(160).collect();
    Some(project)
}

/// Codex compares literal session directories before pagination. Cover the normal and
/// verbatim drive spellings used by different versions of the Windows host.
pub(super) fn filters(path: &str) -> Value {
    #[cfg(windows)]
    {
        let mut drive = path.replace('/', r"\");
        if drive.len() > 3 {
            drive.truncate(drive.trim_end_matches('\\').len());
        }
        let extended = format!(r"\\?\{drive}");
        json!([path, drive, extended])
    }
    #[cfg(not(windows))]
    json!(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lists_saved_empty_and_older_projects_without_transcripts_or_scratch_paths() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path();
        let root = home.join("private");
        let cwd = |name: &str| home.join(name).to_string_lossy().into_owned();
        let db = rusqlite::Connection::open(home.join("state_5.sqlite")).unwrap();
        let schema = "CREATE TABLE threads (id TEXT, cwd TEXT, title TEXT, updated_at INTEGER, archived INTEGER)";
        db.execute_batch(schema).unwrap();
        for (id, name, archived) in [
            ("one", "existing", 0),
            ("two", "existing", 0),
            ("old", "old", 0),
            ("detached", "removed", 0),
            ("private", "private/scratch", 0),
            ("hidden", "archived", 1),
        ] {
            db.execute(
                "INSERT INTO threads VALUES (?1,?2,'private title',1,?3)",
                rusqlite::params![id, cwd(name), archived],
            )
            .unwrap();
        }
        let catalog = || Catalog {
            projects: vec![
                Project {
                    name: "Empty project".into(),
                    cwd: cwd("empty"),
                },
                Project {
                    name: "Friendly label".into(),
                    cwd: cwd("existing"),
                },
                Project {
                    name: "Hidden".into(),
                    cwd: cwd("private/scratch"),
                },
                Project {
                    name: "Relative".into(),
                    cwd: "relative".into(),
                },
                Project {
                    name: "Network".into(),
                    cwd: r"\\host\share".into(),
                },
            ],
            project_overrides: HashMap::from([("detached".into(), String::new())]),
        };
        let reply = page(home, &root, catalog(), ("", 0)).unwrap();
        assert_eq!(
            reply["projects"],
            json!([
                {"name":"Empty project","cwd":cwd("empty")},
                {"name":"Friendly label","cwd":cwd("existing")},
                {"name":"old","cwd":cwd("old")}
            ])
        );
        assert_eq!(reply["nextCursor"], Value::Null);
        let search = page(home, &root, catalog(), ("friENDly", 0)).unwrap();
        assert_eq!(search["projects"].as_array().unwrap().len(), 1);
    }

    #[test]
    fn pagination_deduplicates_before_slicing() {
        let dir = tempfile::tempdir().unwrap();
        let catalog = || Catalog {
            projects: (0..=PAGE_SIZE)
                .flat_map(|n| [n, n])
                .map(|n| Project {
                    cwd: dir
                        .path()
                        .join(n.to_string())
                        .to_string_lossy()
                        .into_owned(),
                    name: String::new(),
                })
                .collect(),
            project_overrides: HashMap::new(),
        };
        let read = |offset| {
            page(
                dir.path(),
                &dir.path().join("scratch"),
                catalog(),
                ("", offset),
            )
            .unwrap()
        };
        let first = read(0);
        assert_eq!(first["nextCursor"], PAGE_SIZE.to_string());
        assert_eq!(first["projects"].as_array().unwrap().len(), PAGE_SIZE);
        let last = read(PAGE_SIZE);
        assert_eq!(last["projects"][0]["name"], PAGE_SIZE.to_string());
        assert_eq!(last["nextCursor"], Value::Null);
    }
}
