//! Host-only membership index. Names and transcripts never cross IPC on this path.
use super::{query, storage, GuiError, GuiResponse, Result};
use serde::Serialize;
use std::path::{Path, PathBuf};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct IndexRow {
    id: String,
    cwd: String,
    updated_at: i64,
}

pub(in crate::codex_gui) async fn load(
    home: PathBuf,
    root: PathBuf,
    archived: bool,
) -> Result<GuiResponse> {
    tauri::async_runtime::spawn_blocking(move || {
        let index = read(&home, &root, archived).map_err(|_| GuiError::GroupMembers)?;
        Ok(GuiResponse {
            data: serde_json::to_value(index).map_err(|_| GuiError::GroupMembers)?,
        })
    })
    .await
    .map_err(|_| GuiError::GroupMembers)?
}

/// Use the same unarchived membership and explicit folder removals as the Agent Hub sidebar.
pub(in crate::codex_gui) fn project_paths(
    home: &Path,
    root: &Path,
    mut overrides: std::collections::HashMap<String, String>,
) -> rusqlite::Result<impl Iterator<Item = String>> {
    let rows = read(home, root, false)?;
    Ok(rows.into_iter().filter_map(move |row| {
        let path = overrides.remove(&row.id).unwrap_or(row.cwd);
        (!path.is_empty()).then_some(path)
    }))
}

fn read(home: &Path, root: &Path, archived: bool) -> rusqlite::Result<Vec<IndexRow>> {
    let connection = storage::open(home)?;
    storage::functions(&connection, root)?;
    // Use the same source, projectless-root and preview filters as the member picker.
    // Presentation overrides and explicit group placement can change without a database write.
    let sql = format!(
        "{} SELECT id, cwd, updated / 1000 FROM conversations WHERE archived = ?1
        ORDER BY updated DESC, id DESC",
        query::members(&connection)?
    );
    let mut statement = connection.prepare(&sql)?;
    let rows = statement.query_map([archived], |row| {
        Ok(IndexRow {
            id: row.get(0)?,
            cwd: row.get(1)?,
            updated_at: row.get(2)?,
        })
    })?;
    rows.collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::Connection;

    #[test]
    fn finds_cold_projects_and_only_returns_visible_membership() {
        let home = tempfile::tempdir().unwrap();
        let connection = Connection::open(home.path().join("state_5.sqlite")).unwrap();
        connection
            .execute_batch(
                "CREATE TABLE threads(id TEXT PRIMARY KEY, title TEXT, preview TEXT, cwd TEXT,
                updated_at INTEGER, archived INTEGER, source TEXT);
             WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM seq WHERE n<1500)
             INSERT INTO threads SELECT 't'||n, 'private title', 'private preview',
                CASE WHEN n>500 THEN '/hot' ELSE '/other/'||((n-1)/5) END, n, 0, 'cli' FROM seq;
             INSERT INTO threads VALUES ('archived','title','p','/cold',1,1,'vscode'),
             ('hidden','title','p','/private/123',0,0,'atlas'),
             ('empty','title','','/empty',0,0,'cli'), ('exec','title','p','/exec',0,0,'exec');",
            )
            .unwrap();
        let root = Path::new("/private");
        let recent = read(home.path(), root, false).unwrap();
        assert_eq!(recent.len(), 1501);
        assert_eq!(recent[0].cwd, "/hot");
        assert_eq!(recent[1000].cwd, "/other/99");
        assert_eq!(recent[1500].cwd, "");
        let value = serde_json::to_value(&recent[0]).unwrap();
        assert_eq!(
            value,
            serde_json::json!({"id":"t1500","cwd":"/hot","updatedAt":1500})
        );
        let archived = read(home.path(), root, true).unwrap();
        assert_eq!(archived.len(), 1);
        assert_eq!(archived[0].id, "archived");
    }
}
