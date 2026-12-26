use super::{gui_runtime::GuiProxyError, ProxyServiceTier};
use crate::codex_gui::GuiState;
use std::{collections::BTreeMap, fs, path::Path, sync::Mutex};
use tauri::{AppHandle, Manager, Runtime};

const SPEED_FILE: &str = "codex-gui-request-speeds.json";
const MAX_ID_BYTES: usize = 200;
type Result<T> = std::result::Result<T, GuiProxyError>;

/// GUI speed is independent of the external proxy and applies to subsequent requests.
#[derive(Clone, Copy, Debug, Default, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum GuiRequestSpeed {
    #[default]
    Normal,
    Fast,
    Ultrafast,
}

impl GuiRequestSpeed {
    pub(super) fn service_tier(self) -> ProxyServiceTier {
        match self {
            Self::Normal => ProxyServiceTier::Default,
            Self::Fast => ProxyServiceTier::Priority,
            Self::Ultrafast => ProxyServiceTier::Ultrafast,
        }
    }
}

/// Only accelerated threads need an entry. The draft is never a fallback for an existing thread.
#[derive(Clone, Default, serde::Deserialize, serde::Serialize)]
struct Choices {
    draft: GuiRequestSpeed,
    threads: BTreeMap<String, GuiRequestSpeed>,
}

impl Choices {
    fn load(path: &Path) -> Result<Self> {
        match fs::read(path) {
            Ok(bytes) => serde_json::from_slice(&bytes).map_err(|_| GuiProxyError::Unavailable),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(Self::default()),
            Err(_) => Err(GuiProxyError::Unavailable),
        }
    }

    fn get(&self, thread_id: Option<&str>) -> GuiRequestSpeed {
        match thread_id {
            Some(id) => self.threads.get(id).copied().unwrap_or_default(),
            None => self.draft,
        }
    }

    fn set(&mut self, thread_id: Option<&str>, speed: GuiRequestSpeed) {
        match thread_id {
            None => self.draft = speed,
            Some(id) if speed == GuiRequestSpeed::Normal => {
                self.threads.remove(id);
            }
            Some(id) => {
                self.threads.insert(id.to_owned(), speed);
            }
        }
    }
}

/// The private proxy and IPC workers share the last successfully committed choices.
#[derive(Default)]
pub(super) struct SpeedStore(Mutex<Option<Choices>>);

impl SpeedStore {
    fn access(
        &self,
        root: &Path,
        thread_id: Option<&str>,
        update: Option<GuiRequestSpeed>,
    ) -> Result<GuiRequestSpeed> {
        if let Some(id) = thread_id {
            if id.is_empty()
                || id.len() > MAX_ID_BYTES
                || !id
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
            {
                return Err(GuiProxyError::Unavailable);
            }
        }
        let mut cache = self.0.lock().map_err(|_| GuiProxyError::Unavailable)?;
        let path = root.join(SPEED_FILE);
        let choices = match cache.as_mut() {
            Some(choices) => choices,
            None => cache.insert(Choices::load(&path)?),
        };
        let current = choices.get(thread_id);
        let Some(speed) = update.filter(|speed| *speed != current) else {
            return Ok(current);
        };
        let mut next = choices.clone();
        next.set(thread_id, speed);
        let value = serde_json::to_value(&next).map_err(|_| GuiProxyError::Unavailable)?;
        crate::storage::write_json_atomic(&path, &value).map_err(|_| GuiProxyError::Unavailable)?;
        *choices = next;
        Ok(speed)
    }
}

pub(super) fn access<R: Runtime>(
    app: &AppHandle<R>,
    thread_id: Option<&str>,
    update: Option<GuiRequestSpeed>,
) -> Result<GuiRequestSpeed> {
    let root = app
        .path()
        .app_data_dir()
        .map_err(|_| GuiProxyError::Unavailable)?;
    app.try_state::<GuiState>()
        .ok_or(GuiProxyError::Unavailable)?
        .proxy
        .speeds
        .access(&root, thread_id, update)
}

/// Capture the source before the asynchronous start so a later edit cannot change the first request.
pub(crate) async fn initial<R: Runtime>(
    app: &AppHandle<R>,
    source: Option<&str>,
) -> GuiRequestSpeed {
    let app = app.clone();
    let source = source.map(str::to_owned);
    // A damaged preference must not prevent creating conversations, especially for direct providers.
    match tauri::async_runtime::spawn_blocking(move || access(&app, source.as_deref(), None)).await
    {
        Ok(Ok(speed)) => speed,
        _ => GuiRequestSpeed::Normal,
    }
}

/// The conversation already exists. A failed preference write must not make the caller create it again.
pub(crate) async fn created<R: Runtime>(app: &AppHandle<R>, id: &str, speed: GuiRequestSpeed) {
    if speed == GuiRequestSpeed::Normal {
        return;
    }
    let app = app.clone();
    let id = id.to_owned();
    let saved = tauri::async_runtime::spawn_blocking(move || {
        access(&app, Some(&id), Some(speed))?;
        crate::codex_gui::web::publish(
            &app,
            "codex-gui-request-settings-changed",
            &serde_json::json!({ "threadId": id, "speed": speed }),
        );
        Ok::<(), GuiProxyError>(())
    })
    .await;
    if !matches!(saved, Ok(Ok(()))) {
        eprintln!("Could not save the initial conversation speed");
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use GuiRequestSpeed::{Fast, Normal, Ultrafast};

    #[test]
    fn each_conversation_survives_restart_and_reset_independently() {
        let dir = tempfile::tempdir().unwrap();
        let store = SpeedStore::default();
        let save = |id, speed| store.access(dir.path(), id, Some(speed)).unwrap();
        save(None, Ultrafast);
        save(Some("one"), Fast);
        save(Some("two"), Ultrafast);
        save(Some("two"), Normal);
        let restored = SpeedStore::default();
        let read = |id| restored.access(dir.path(), id, None).unwrap();
        assert_eq!(read(None), Ultrafast);
        assert_eq!(read(Some("one")), Fast);
        assert_eq!(read(Some("two")), Normal);
        assert_eq!(read(Some("unseen")), Normal);
    }

    #[test]
    fn invalid_targets_and_failed_writes_cannot_change_confirmed_speed() {
        let dir = tempfile::tempdir().unwrap();
        let store = SpeedStore::default();
        for id in ["", " ", "../one", "a/b", &"a".repeat(MAX_ID_BYTES + 1)] {
            assert!(store.access(dir.path(), Some(id), Some(Fast)).is_err());
        }
        assert_eq!(store.access(dir.path(), None, None).unwrap(), Normal);
        fs::create_dir(dir.path().join(SPEED_FILE)).unwrap();
        assert!(store.access(dir.path(), Some("one"), Some(Fast)).is_err());
        assert_eq!(store.access(dir.path(), Some("one"), None).unwrap(), Normal);
    }

    #[test]
    fn validates_wire_values_and_maps_each_speed_to_its_own_tier() {
        for (name, tier) in [
            ("normal", "default"),
            ("fast", "priority"),
            ("ultrafast", "ultrafast"),
        ] {
            let speed: GuiRequestSpeed = serde_json::from_value(serde_json::json!(name)).unwrap();
            assert_eq!(speed.service_tier().as_str(), tier);
            assert_eq!(serde_json::to_value(speed).unwrap(), name);
        }
        assert!(serde_json::from_value::<GuiRequestSpeed>(serde_json::json!("unknown")).is_err());
    }
}
