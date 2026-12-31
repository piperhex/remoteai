use super::{Client, GuiError, Result};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashSet;

impl Client {
    /// Reload changed tools before the next turn without interrupting active conversations.
    pub(super) async fn refresh_plugins(&self) -> Result<()> {
        let home = self.home.clone();
        let revision = tauri::async_runtime::spawn_blocking(move || {
            std::fs::read(home.join("config.toml"))
                .map(|bytes| format!("{:x}", Sha256::digest(bytes)))
                .map_err(|_| GuiError::Startup)
        })
        .await
        .map_err(|_| GuiError::Startup)??;
        refresh_if_changed(&self.plugin_revision, revision, || {
            self.reload_if_isolated()
        })
        .await
    }

    // Codex reloads servers globally, even for previously configured threads. Keep the revision
    // pending until idle cleanup releases project sessions. New chats still load their own config.
    async fn reload_if_isolated(&self) -> Result<bool> {
        let Ok(_guard) = self.project_loads.try_write() else {
            return Ok(false);
        };
        let bound = crate::codex_gui::agent_projects::thread_ids(&self.projectless_root)?;
        if !bound.is_empty()
            && !can_reload(&bound, |cursor| {
                self.exchange(
                    "thread/loaded/list",
                    json!({"cursor":cursor,"limit":100}),
                    None,
                )
            })
            .await?
        {
            return Ok(false);
        }
        self.exchange("config/mcpServer/reload", json!({}), None)
            .await?;
        Ok(true)
    }
}

async fn can_reload<F, Fut>(bound: &HashSet<String>, mut page: F) -> Result<bool>
where
    F: FnMut(Option<String>) -> Fut,
    Fut: std::future::Future<Output = Result<Value>>,
{
    let mut cursor = None;
    let mut seen = HashSet::new();
    loop {
        let loaded = page(cursor.take()).await?;
        let Some(ids) = loaded["data"].as_array() else {
            return Ok(false);
        };
        if ids
            .iter()
            .any(|id| id.as_str().is_none_or(|value| bound.contains(value)))
        {
            return Ok(false);
        }
        match loaded.get("nextCursor") {
            None | Some(Value::Null) => return Ok(true),
            Some(Value::String(next)) if !next.is_empty() && seen.insert(next.clone()) => {
                cursor = Some(next.clone())
            }
            _ => return Ok(false),
        }
    }
}

async fn refresh_if_changed<F, Fut>(
    previous: &tokio::sync::Mutex<Option<String>>,
    revision: String,
    reload: F,
) -> Result<()>
where
    F: FnOnce() -> Fut,
    Fut: std::future::Future<Output = Result<bool>>,
{
    let mut previous = previous.lock().await;
    if previous.as_ref() == Some(&revision) {
        return Ok(());
    }
    if reload().await? {
        *previous = Some(revision);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    #[tokio::test]
    async fn configuration_changes_reload_once_before_concurrent_turns() {
        let previous = tokio::sync::Mutex::new(None);
        let calls = AtomicUsize::new(0);
        let reload = || async {
            calls.fetch_add(1, Ordering::SeqCst);
            Ok(true)
        };
        let (first, second) = tokio::join!(
            refresh_if_changed(&previous, "installed".into(), reload),
            refresh_if_changed(&previous, "installed".into(), reload)
        );
        first.unwrap();
        second.unwrap();
        assert_eq!(calls.load(Ordering::SeqCst), 1);
        refresh_if_changed(&previous, "disabled".into(), reload)
            .await
            .unwrap();
        assert_eq!(calls.load(Ordering::SeqCst), 2);
    }

    #[tokio::test]
    async fn global_reload_waits_for_project_threads_on_every_page() {
        let projects = HashSet::from(["project".to_owned()]);
        let previous = tokio::sync::Mutex::new(None);
        refresh_if_changed(&previous, "new".into(), || {
            can_reload(&projects, |cursor| async move {
                Ok(if cursor.is_none() {
                    json!({"data":["ordinary"],"nextCursor":"more"})
                } else {
                    json!({"data":["project"],"nextCursor":null})
                })
            })
        })
        .await
        .unwrap();
        assert!(previous.lock().await.is_none());
        for response in [json!({}), json!({"data":["ordinary"],"nextCursor":"loop"})] {
            assert!(
                !can_reload(&projects, |_| std::future::ready(Ok(response.clone())))
                    .await
                    .unwrap()
            );
        }
        refresh_if_changed(&previous, "new".into(), || {
            can_reload(&projects, |_| async {
                Ok(json!({"data":["ordinary"],"nextCursor":null}))
            })
        })
        .await
        .unwrap();
        assert_eq!(previous.lock().await.as_deref(), Some("new"));
    }

    #[tokio::test]
    async fn failed_refresh_remains_pending_for_the_next_attempt() {
        let previous = tokio::sync::Mutex::new(Some("before".into()));
        assert!(
            refresh_if_changed(&previous, "after".into(), || async { Err(GuiError::Rpc) })
                .await
                .is_err()
        );
        assert_eq!(previous.lock().await.as_deref(), Some("before"));
        refresh_if_changed(&previous, "after".into(), || async { Ok(true) })
            .await
            .unwrap();
        assert_eq!(previous.lock().await.as_deref(), Some("after"));
    }
}
