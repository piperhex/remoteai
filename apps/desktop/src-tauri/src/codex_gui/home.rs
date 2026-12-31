use super::error::{GuiError, Result};
use std::{
    fs,
    path::{Path, PathBuf},
};
use tauri::AppHandle;
use toml_edit::{value, DocumentMut};

pub(crate) const GUI_PROVIDER_ID: &str = "codex-switch-gui";
const MODEL_CACHE_FILE: &str = "models_cache.json";

#[cfg(test)]
#[path = "home_catalog_tests.rs"]
mod catalog_tests;

/// The CLI sees one proxy credential, so account changes must expire its shared catalog cache.
pub(super) fn clear_model_cache(home: &Path) -> Result<()> {
    match fs::remove_file(home.join(MODEL_CACHE_FILE)) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(_) => Err(GuiError::Startup),
    }
}

/// Older conversations can contain the shared provider; always resume them on the GUI route.
pub(super) fn scope_thread_request(method: &str, params: &mut serde_json::Value) {
    if matches!(method, "thread/start" | "thread/resume" | "thread/fork") {
        params["modelProvider"] = serde_json::json!(GUI_PROVIDER_ID);
    }
}

/// Import initial preferences while keeping GUI authentication and routing independent.
pub(super) fn prepare<R: tauri::Runtime>(app: &AppHandle<R>) -> Result<PathBuf> {
    let source = crate::storage::resolve_paths(app).map_err(|_| GuiError::Startup)?;
    let target = crate::codex_home::gui_home(app).map_err(|_| GuiError::Startup)?;
    super::account_selection::read(app).map_err(|_| GuiError::Startup)?;
    let base_url =
        crate::local_proxy::gui_runtime::ensure_started(app).map_err(|_| GuiError::Startup)?;
    let _guard =
        crate::local_proxy::websocket_settings::config_guard().map_err(|_| GuiError::Startup)?;
    let enabled =
        crate::local_proxy::websocket_settings::gui_enabled(app).map_err(|_| GuiError::Startup)?;
    prepare_from(&source.codex_home, &target, &base_url, enabled)?;
    Ok(target)
}

pub(super) fn prepare_from(
    source: &Path,
    target: &Path,
    base_url: &str,
    websockets: bool,
) -> Result<()> {
    fs::create_dir_all(target).map_err(|_| GuiError::Startup)?;
    if !source.is_absolute() {
        return Err(GuiError::Startup);
    }
    let source = if source.exists() {
        source.canonicalize().map_err(|_| GuiError::Startup)?
    } else {
        source.to_path_buf()
    };
    let target = target.canonicalize().map_err(|_| GuiError::Startup)?;
    prepare_config(&source, &target, base_url, websockets)?;
    Ok(())
}

fn prepare_config(source: &Path, target: &Path, base_url: &str, websockets: bool) -> Result<()> {
    // Import once; subsequent connections preserve edits made to the GUI's own configuration.
    let config = match read_optional(&target.join("config.toml"))? {
        Some(config) => config,
        None => imported_config(source)?,
    };
    let config = isolated_config(&config, target, base_url, websockets)?;
    crate::storage::write_text_if_changed(&target.join("config.toml"), &config)
        .map_err(|_| GuiError::Startup)?;
    Ok(())
}

fn imported_config(source: &Path) -> Result<String> {
    let config = read_optional(&source.join("config.toml"))?.unwrap_or_default();
    let mut document = config
        .parse::<DocumentMut>()
        .map_err(|_| GuiError::Startup)?;
    // Only the initial import excludes another account's catalog. Explicit GUI edits persist.
    document.remove("model_catalog_json");
    Ok(document.to_string())
}

fn read_optional(path: &Path) -> Result<Option<String>> {
    match fs::read_to_string(path) {
        Ok(content) => Ok(Some(content)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(_) => Err(GuiError::Startup),
    }
}

fn isolated_config(
    config: &str,
    target: &Path,
    base_url: &str,
    websockets: bool,
) -> Result<String> {
    let mut document = config
        .parse::<DocumentMut>()
        .map_err(|_| GuiError::Startup)?;
    crate::codex_config::remove_imported_proxy_base(&mut document);
    document["sqlite_home"] = value(target.to_string_lossy().as_ref());
    document["log_dir"] = value(target.join("log").to_string_lossy().as_ref());
    document["cli_auth_credentials_store"] = value("file");
    configure_model_discovery(&mut document)?;
    configure_gui_proxy(&mut document, base_url, websockets)?;
    Ok(document.to_string())
}

/// Naming uses only the GUI model route, without user MCP servers, plugins or project instructions.
pub(super) fn prepare_title_home(gui_home: &Path, base_url: &str) -> Result<PathBuf> {
    let target = gui_home.join("title-generator");
    fs::create_dir_all(&target).map_err(|_| GuiError::Startup)?;
    let mut config = isolated_config("", &target, base_url, false)?
        .parse::<DocumentMut>()
        .map_err(|_| GuiError::Startup)?;
    // Disable extension startup before initialize; thread overrides only affect later turns.
    config["features"]["image_generation"] = value(false);
    config["model_providers"][GUI_PROVIDER_ID]["http_headers"]
        [crate::codex_config::LOCAL_PROXY_REQUEST_PURPOSE_HEADER] =
        value(crate::codex_config::TITLE_GENERATION_REQUEST_PURPOSE);
    crate::storage::write_text_if_changed(&target.join("config.toml"), &config.to_string())
        .map_err(|_| GuiError::Startup)?;
    Ok(target)
}

fn configure_model_discovery(document: &mut DocumentMut) -> Result<()> {
    use toml_edit::{Item, Table};
    if !document.contains_key("features") {
        document["features"] = Item::Table(Table::new());
    }
    // The GUI authenticates to its own proxy; CLI defaults otherwise use only bundled models.
    document["features"]
        .as_table_like_mut()
        .ok_or(GuiError::Startup)?
        .insert("api_key_model_discovery", value(true));
    Ok(())
}

fn configure_gui_proxy(document: &mut DocumentMut, base_url: &str, websockets: bool) -> Result<()> {
    use toml_edit::{Item, Table};
    document["model_provider"] = value(GUI_PROVIDER_ID);
    let mut provider = Table::new();
    provider["name"] = value("Codex GUI");
    provider["base_url"] = value(base_url);
    provider["model_catalog_url"] = value(format!("{}/models", base_url.trim_end_matches('/')));
    provider["wire_api"] = value("responses");
    provider["requires_openai_auth"] = value(false);
    provider["experimental_bearer_token"] = value(crate::codex_config::LOCAL_PROXY_TOKEN);
    provider["http_headers"] = Item::Value(toml_edit::Value::InlineTable(
        crate::codex_config::proxy_headers(),
    ));
    provider["supports_websockets"] = value(websockets);
    if !document.contains_key("model_providers") {
        document["model_providers"] = Item::Table(Table::new());
    }
    document["model_providers"]
        .as_table_mut()
        .ok_or(GuiError::Startup)?
        .insert(GUI_PROVIDER_ID, Item::Table(provider));
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::isolated_config;
    use crate::codex_config::{LOCAL_PROXY_ACTOR_AUTHORIZATION_HEADER, LOCAL_PROXY_TOKEN};
    use toml_edit::DocumentMut;

    #[test]
    fn gui_ignores_external_official_loopback_but_preserves_unrelated_settings() {
        let base = "http://127.0.0.1:42123/codex-gui/v1";
        let external = "model_provider = 'openai'\n\
            openai_base_url = 'http://127.0.0.1:42000/codex-switch-official/v1'\n";
        let config = isolated_config(external, &std::env::temp_dir(), base, false).unwrap();
        let doc = config.parse::<DocumentMut>().unwrap();
        assert_eq!(doc["model_provider"].as_str(), Some("codex-switch-gui"));
        assert_eq!(
            doc["model_providers"]["codex-switch-gui"]["base_url"].as_str(),
            Some(base)
        );
        assert!(doc.get("openai_base_url").is_none());
        let edited = "openai_base_url = 'https://custom.example/v1'\n";
        assert!(isolated_config(edited, &std::env::temp_dir(), base, true)
            .unwrap()
            .contains(edited));
    }

    #[test]
    fn repairs_existing_gui_provider_without_changing_model_or_routing() {
        let previous = r#"
model = "saved-model"
[model_providers.codex-switch-gui]
name = "Codex GUI"
base_url = "http://127.0.0.1:15722/codex-gui/v1"
requires_openai_auth = false
"#;
        let root = std::env::temp_dir();
        let base_url = "http://127.0.0.1:54321/codex-gui/v1";
        let repaired = isolated_config(previous, &root, base_url, true).unwrap();
        let document: DocumentMut = repaired.parse().unwrap();
        let provider = &document["model_providers"]["codex-switch-gui"];
        assert_eq!(document["model"].as_str(), Some("saved-model"));
        assert_eq!(
            document["model_provider"].as_str(),
            Some("codex-switch-gui")
        );
        assert_eq!(
            provider["http_headers"][LOCAL_PROXY_ACTOR_AUTHORIZATION_HEADER].as_str(),
            Some(LOCAL_PROXY_TOKEN)
        );
        assert_eq!(provider["requires_openai_auth"].as_bool(), Some(false));
        assert_eq!(provider["base_url"].as_str(), Some(base_url));
        assert_eq!(
            isolated_config(&repaired, &root, base_url, true).unwrap(),
            repaired
        );
        assert_eq!(provider["supports_websockets"].as_bool(), Some(true));
    }
}
