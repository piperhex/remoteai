//! Restore the GUI picker from its account-scoped CLI cache without requesting discovery.
use std::{
    collections::HashSet,
    fs,
    path::{Path, PathBuf},
};

use serde::{Deserialize, Serialize};
use serde_json::json;

use super::{
    error::{GuiError, Result},
    protocol::GuiResponse,
};

#[derive(Deserialize)]
struct Catalog {
    models: Vec<CachedModel>,
}

#[derive(Deserialize)]
struct CachedModel {
    #[serde(default)]
    slug: String,
    #[serde(default)]
    id: String,
    #[serde(default)]
    input_modalities: Option<Vec<String>>,
    #[serde(default)]
    display_name: String,
    #[serde(default)]
    visibility: String,
    #[serde(default)]
    default_reasoning_level: Option<String>,
    #[serde(default)]
    supported_reasoning_levels: Vec<ReasoningLevel>,
    #[serde(default)]
    priority: i64,
}

#[derive(Deserialize, Serialize)]
struct ReasoningLevel {
    #[serde(rename(serialize = "reasoningEffort", deserialize = "effort"))]
    effort: String,
    #[serde(default)]
    description: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Model {
    id: String,
    model: String,
    display_name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    input_modalities: Option<Vec<String>>,
    is_default: bool,
    default_reasoning_effort: String,
    supported_reasoning_efforts: Vec<ReasoningLevel>,
}

pub(super) fn read(home: &Path, cursor: Option<String>) -> Result<GuiResponse> {
    if cursor.is_some() {
        return Err(GuiError::InvalidRequest);
    }
    from_value(&load_catalog(home)?)
}

pub(super) fn from_value(value: &serde_json::Value) -> Result<GuiResponse> {
    response(Catalog::deserialize(value).map_err(|_| GuiError::ModelCatalog)?)
}

pub(super) fn has_custom_catalog(home: &Path) -> Result<bool> {
    Ok(catalog_path(home)? != home.join("models_cache.json"))
}

/// Return only the GUI source cache; never fall back to a different account or network.
pub(crate) fn cached_catalog(home: &Path) -> std::result::Result<serde_json::Value, String> {
    load_catalog(home).map_err(|error| error.to_string())
}

fn load_catalog(home: &Path) -> Result<serde_json::Value> {
    let path = catalog_path(home)?;
    let bytes = match fs::read(&path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Ok(json!({ "models": [] }));
        }
        Err(_) => return Err(GuiError::ModelCatalog),
    };
    let mut catalog = serde_json::from_slice(&bytes).map_err(|_| GuiError::ModelCatalog)?;
    if path == home.join("models_cache.json") {
        crate::local_proxy::gui_images::restore_catalog(home, &mut catalog);
    }
    Ok(catalog)
}

fn catalog_path(home: &Path) -> Result<PathBuf> {
    let config = match fs::read_to_string(home.join("config.toml")) {
        Ok(config) => config,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => String::new(),
        Err(_) => return Err(GuiError::ModelCatalog),
    };
    let config = config
        .parse::<toml_edit::DocumentMut>()
        .map_err(|_| GuiError::ModelCatalog)?;
    Ok(config
        .get("model_catalog_json")
        .and_then(|item| item.as_str())
        .map(|path| home.join(path))
        .unwrap_or_else(|| home.join("models_cache.json")))
}

/// Expire only the CLI timestamp so an explicit refresh bypasses its TTL without losing data.
pub(super) fn expire(home: &Path) -> Result<()> {
    let path = home.join("models_cache.json");
    let bytes = match fs::read(&path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(_) => return Err(GuiError::ModelCatalog),
    };
    // Let the CLI recover corrupt caches itself; do not overwrite unreadable contents here.
    let Ok(mut catalog) = serde_json::from_slice::<serde_json::Value>(&bytes) else {
        return Ok(());
    };
    if !catalog.is_object() {
        return Ok(());
    }
    crate::local_proxy::gui_images::restore_catalog(home, &mut catalog);
    mark_expired(&mut catalog);
    crate::storage::write_json_atomic(&path, &catalog).map_err(|_| GuiError::ModelCatalog)
}

pub(super) fn mark_expired(catalog: &mut serde_json::Value) {
    catalog["fetched_at"] = json!("2000-01-01T00:00:00Z");
}

fn response(mut catalog: Catalog) -> Result<GuiResponse> {
    catalog.models.sort_by_key(|model| model.priority);
    let mut seen = HashSet::new();
    let models: Vec<Model> = catalog
        .models
        .into_iter()
        .map(|mut entry| {
            if entry.slug.is_empty() {
                entry.slug = std::mem::take(&mut entry.id);
            }
            entry
        })
        .filter(|entry| entry.visibility != "hide" && !entry.slug.trim().is_empty())
        .filter(|entry| seen.insert(entry.slug.clone()))
        .enumerate()
        .map(|(index, entry)| Model {
            id: entry.slug.clone(),
            display_name: if entry.display_name.is_empty() {
                entry.slug.clone()
            } else {
                entry.display_name
            },
            model: entry.slug,
            input_modalities: entry.input_modalities,
            is_default: index == 0,
            default_reasoning_effort: entry
                .default_reasoning_level
                .unwrap_or_else(|| "medium".into()),
            supported_reasoning_efforts: entry.supported_reasoning_levels,
        })
        .collect();
    Ok(GuiResponse {
        data: json!({ "data": models, "nextCursor": null }),
    })
}

impl super::GuiState {
    /// Expire the CLI cache even when disconnected so startup observes the new input capability.
    /// This passive refresh never opens an official discovery request. Both updates
    /// are best effort because the routing choice is durable even if the CLI has exited.
    pub(crate) async fn refresh_image_input(&self, home: PathBuf) {
        let _ = tauri::async_runtime::spawn_blocking(move || {
            super::account_selection::expire_image_capabilities(&home);
        })
        .await;
        if let Ok(client) = super::connected(self).await {
            let _ = client.request("model/list", json!({"limit": 1})).await;
        }
    }
}

#[cfg(test)]
#[path = "model_catalog_cache_tests.rs"]
mod tests;
