//! Official and Admin reads share one refresh. A new refresh drops the old network
//! cancellation sender before it waits for a connection, credentials or a response.
use super::{
    account_selection::{self, GuiAccountSelection},
    connected, model_catalog_cache, model_context, GuiError, GuiResponse, GuiState, Result,
};
use crate::local_proxy::GUI_REFRESH_TIMEOUT;
use serde::Deserialize;
use serde_json::{json, Value};
use std::path::Path;
use tauri::{AppHandle, Manager, Runtime};
use tokio::{
    sync::{watch, Mutex},
    time::Instant,
};
use uuid::Uuid;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Query {
    refresh_id: Uuid,
    account_id: String,
    source: Source,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Source {
    Official,
    Provider,
    Admin,
    Cancel,
}

struct Active {
    id: Uuid,
    account_id: String,
    started: Instant,
    cancel: watch::Sender<()>,
    allow_backup: bool,
}

impl Active {
    fn matches(&self, query: &Query) -> bool {
        self.id == query.refresh_id && self.account_id == query.account_id
    }
}

#[derive(Default)]
pub(super) struct Refreshes(Mutex<Option<Active>>);

impl Refreshes {
    /// Called by the account selection worker under the selection lock.
    pub(super) fn cancel_all(&self) {
        *self.0.blocking_lock() = None;
    }

    async fn begin(&self, query: &Query) -> Result<Option<(watch::Receiver<()>, Instant)>> {
        if query.account_id.trim().is_empty() || query.account_id.len() > 160 {
            return Err(GuiError::InvalidRequest);
        }
        let mut active = self.0.lock().await;
        if matches!(query.source, Source::Official | Source::Provider) {
            *active = Some(Active {
                id: query.refresh_id,
                account_id: query.account_id.clone(),
                started: Instant::now(),
                cancel: watch::channel(()).0,
                allow_backup: query.source == Source::Official,
            });
        }
        let current = active.as_mut().filter(|entry| entry.matches(query));
        if query.source == Source::Cancel {
            if current.is_some() {
                *active = None;
            }
            return Ok(None);
        }
        let current = current.ok_or(GuiError::ModelCatalog)?;
        if current.started.elapsed() >= GUI_REFRESH_TIMEOUT {
            *active = None;
            return Err(GuiError::ModelCatalog);
        }
        if query.source == Source::Admin && !std::mem::take(&mut current.allow_backup) {
            return Err(GuiError::InvalidRequest);
        }
        Ok(Some((current.cancel.subscribe(), current.started)))
    }

    /// Serialize only the final cache update. A backup cannot overwrite a completed
    /// official result, even if both network requests finished on the same tick.
    fn publish(
        &self,
        query: &Query,
        write: impl FnOnce() -> Result<GuiResponse>,
    ) -> Result<GuiResponse> {
        let mut active = self.0.blocking_lock();
        if !active.as_ref().is_some_and(|entry| {
            entry.matches(query) && entry.started.elapsed() < GUI_REFRESH_TIMEOUT
        }) {
            return Err(GuiError::ModelCatalog);
        }
        let result = write()?;
        if query.source != Source::Admin {
            *active = None;
        }
        Ok(result)
    }

    /// Keep the primary failure available for one immediate fallback, then release the session.
    async fn finish(&self, id: Uuid, primary_succeeded: bool) {
        let mut active = self.0.lock().await;
        if active.as_ref().is_some_and(|entry| {
            entry.id == id
                && (primary_succeeded
                    || (!entry.allow_backup && entry.cancel.receiver_count() == 0))
        }) {
            *active = None;
        }
    }
}

pub(super) async fn execute(state: &GuiState, query: Query) -> Result<GuiResponse> {
    let Some((cancel, started)) = state.official_catalog.begin(&query).await? else {
        return Ok(GuiResponse { data: Value::Null });
    };
    let client = connected(state).await?;
    let app = client.app.clone();
    let home = client.home.clone();
    let id = query.refresh_id;
    let primary = query.source != Source::Admin;
    let result =
        tauri::async_runtime::spawn_blocking(move || load(&app, &home, query, (cancel, started)))
            .await
            .map_err(|_| GuiError::ModelCatalog)?;
    state
        .official_catalog
        .finish(id, primary && result.is_ok())
        .await;
    result
}

fn load<R: Runtime>(
    app: &AppHandle<R>,
    home: &Path,
    query: Query,
    (cancel, started): (watch::Receiver<()>, Instant),
) -> Result<GuiResponse> {
    let snapshot = account_selection::snapshot(app).map_err(|_| GuiError::ModelCatalog)?;
    let matches = match (&snapshot.selection, query.source) {
        (GuiAccountSelection::Account(id), Source::Official | Source::Admin)
        | (GuiAccountSelection::Provider(id), Source::Provider) => id == &query.account_id,
        _ => false,
    };
    if !matches || cancel.has_changed().is_err() || started.elapsed() >= GUI_REFRESH_TIMEOUT {
        return Err(GuiError::ModelCatalog);
    }
    if model_catalog_cache::has_custom_catalog(home)? {
        return model_catalog_cache::read(home, None);
    }
    let selection = (query.source != Source::Admin).then_some(&snapshot.selection);
    // Keep our receiver alive through validation and publication. A concurrent failed
    // backup must not release this refresh between the network read and the cache write.
    let catalog =
        crate::local_proxy::fetch_gui_model_catalog(app, selection, cancel.clone(), started)
            .map_err(|_| GuiError::ModelCatalog)?;
    let response = model_catalog_cache::from_value(&catalog)?;
    if response.data["data"].as_array().is_none_or(Vec::is_empty) {
        return Err(GuiError::ModelCatalog);
    }
    account_selection::with_current(app, snapshot.revision, || {
        app.state::<GuiState>()
            .official_catalog
            .publish(&query, || {
                save(app, home, catalog)?;
                Ok(response)
            })
    })
    .map_err(|_| GuiError::ModelCatalog)?
    .ok_or(GuiError::ModelCatalog)?
}

fn save<R: Runtime>(app: &AppHandle<R>, home: &Path, mut catalog: Value) -> Result<()> {
    model_context::prepare_catalog(app, &mut catalog, true).map_err(|_| GuiError::ModelCatalog)?;
    crate::local_proxy::gui_context::allow_conversation_capacity(&mut catalog);
    // Upstream ETags describe the unmodified catalog, before GUI capacity overrides.
    catalog["etag"] = json!(null);
    // Keep the original capability in the source cache. The CLI must load the proxy's
    // effective capabilities even if this new catalog would otherwise satisfy its TTL.
    if crate::local_proxy::gui_images::input_enabled(app) {
        model_catalog_cache::mark_expired(&mut catalog);
    }
    crate::storage::write_json_atomic(&home.join("models_cache.json"), &catalog)
        .map_err(|_| GuiError::ModelCatalog)
}

#[cfg(test)]
#[path = "official_catalog_tests.rs"]
mod tests;
