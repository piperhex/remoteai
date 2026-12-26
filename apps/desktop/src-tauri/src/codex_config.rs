use std::fmt;

use toml_edit::{value, Array, DocumentMut, InlineTable, Item, Table, Value};

mod official_compatibility;
mod proxy_route;
pub(crate) use official_compatibility::ensure_official_provider_compatibility;
use official_compatibility::{
    is_official_compatibility_provider, set_official_compatibility_provider,
};
pub(crate) use proxy_route::{
    local_base_url, managed_alias, remove_imported_proxy_base, uses_official_proxy, ProxyRoute,
    OFFICIAL_PROXY_PREFIX,
};

pub(crate) const LOCAL_PROXY_HOST: &str = "127.0.0.1";
pub(crate) const LOCAL_PROXY_PORT: u16 = 15722;
pub(crate) const LOCAL_PROXY_BASE_URL: &str = "http://127.0.0.1:15722/v1";
pub(crate) const LOCAL_PROXY_TOKEN: &str = "CODEX_SWITCH_LOCAL_PROXY";
pub(crate) const LOCAL_PROXY_ACTOR_AUTHORIZATION_HEADER: &str = "x-openai-actor-authorization";
pub(crate) const LOCAL_PROXY_REQUEST_PURPOSE_HEADER: &str = "x-codex-switch-request-purpose";
pub(crate) const TITLE_GENERATION_REQUEST_PURPOSE: &str = "title-generation";
pub(crate) const PREDICTION_REQUEST_PURPOSE: &str = "next-prompt-suggestion";
pub(crate) const HELP_REQUEST_PURPOSE: &str = "remote-ai-help";
pub(crate) const GIT_MESSAGE_REQUEST_PURPOSE: &str = "git-commit-message";
pub(crate) const HELP_ACCOUNT_REVISION_HEADER: &str = "x-remote-ai-help-account-revision";
pub(crate) const LOCAL_PROXY_PROVIDER_ID: &str = "codex-switch-local";

const OFFICIAL_PROVIDER_ID: &str = "openai";
const TOKEN_COMMAND_ARGUMENT: &str = "--print-local-proxy-token";
const TOKEN_COMMAND_TIMEOUT_MS: i64 = 5_000;
const TOKEN_REFRESH_INTERVAL_MS: i64 = 300_000;
const MANAGED_ROOT_KEYS: [&str; 4] = [
    "model_provider",
    "model",
    "disable_response_storage",
    "model_catalog_json",
];

pub(crate) struct LocalProxyConfig<'a> {
    pub(crate) route: ProxyRoute<'a>,
    pub(crate) name: &'a str,
    pub(crate) model: Option<&'a str>,
    pub(crate) model_catalog_filename: Option<&'a str>,
    pub(crate) requires_openai_auth: bool,
    pub(crate) supports_websockets: bool,
    pub(crate) token_command: &'a str,
}

#[derive(Debug)]
pub(crate) enum ConfigError {
    InvalidToml(String),
    InvalidModelProviders,
}

impl fmt::Display for ConfigError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidToml(error) => write!(formatter, "Invalid Codex config.toml: {error}"),
            Self::InvalidModelProviders => {
                formatter.write_str("Codex model_providers must be a TOML table")
            }
        }
    }
}

impl std::error::Error for ConfigError {}

pub(crate) fn apply_local_proxy(
    content: &str,
    options: &LocalProxyConfig<'_>,
) -> Result<String, ConfigError> {
    let mut document = parse_document(content)?;
    proxy_route::select_provider(&mut document, options)?;
    set_proxy_root(&mut document, options);
    replace_local_proxy_table(&mut document, options)?;
    Ok(document.to_string())
}

pub(crate) fn restore_official(
    current: &str,
    backup: Option<&str>,
    model: Option<&str>,
) -> Result<String, ConfigError> {
    let mut document = parse_document(current)?;
    let backup = backup.map(parse_document).transpose()?;
    let preserve_model = proxy_route::managed_base(&document)
        || local_proxy_table(&document)
            .and_then(|provider| provider.get("requires_openai_auth"))
            .and_then(Item::as_bool)
            == Some(true)
        || backup
            .as_ref()
            .is_some_and(|doc| doc.contains_key("openai_base_url"));
    proxy_route::release_base(&mut document, backup.as_ref());
    remove_managed_root(&mut document);
    remove_local_proxy_table(&mut document)?;

    if let Some(backup) = backup.as_ref() {
        restore_managed_root(&mut document, backup);
        restore_custom_provider_if_missing(&mut document, backup)?;
    }
    // Restore even a user-defined table that happened to share the historical ID.
    if let Some(alias) = backup
        .as_ref()
        .filter(|doc| !proxy_route::managed_alias(doc))
        .and_then(local_proxy_table)
    {
        model_providers_mut(&mut document)?
            .insert(LOCAL_PROXY_PROVIDER_ID, Item::Table(alias.clone()));
    } else {
        set_official_compatibility_provider(&mut document)?;
    }
    // Do not activate OpenAI with another provider's URL or replace its saved model.
    if document
        .get("model_provider")
        .and_then(Item::as_str)
        .is_some_and(|id| {
            id != OFFICIAL_PROVIDER_ID
                && (id != LOCAL_PROXY_PROVIDER_ID || !is_official_compatibility_provider(&document))
        })
    {
        return Ok(document.to_string());
    }
    set_root_value(
        &mut document,
        "model_provider",
        Value::from(OFFICIAL_PROVIDER_ID),
    );
    if let Some(model) = model
        .map(str::trim)
        .filter(|model| !(model.is_empty() || preserve_model && document.contains_key("model")))
    {
        set_root_value(&mut document, "model", Value::from(model));
    }
    Ok(document.to_string())
}

pub(crate) fn default_official(model: &str, reasoning_effort: &str) -> String {
    let mut document = DocumentMut::new();
    set_root_value(&mut document, "model", Value::from(model));
    set_root_value(
        &mut document,
        "model_reasoning_effort",
        Value::from(reasoning_effort),
    );
    document.to_string()
}

pub(crate) fn contains_local_proxy(content: &str) -> bool {
    content.parse::<DocumentMut>().is_ok_and(|document| {
        proxy_route::managed_base(&document)
            || proxy_route::managed_alias(&document)
            || (document.get("model_provider").and_then(Item::as_str)
                == Some(LOCAL_PROXY_PROVIDER_ID)
                && local_proxy_table(&document).is_none())
    })
}

/// Reads the saved model without changing unrelated configuration.
pub(crate) fn root_model(content: &str) -> Option<String> {
    parse_document(content)
        .ok()?
        .get("model")?
        .as_str()
        .map(ToOwned::to_owned)
}

fn parse_document(content: &str) -> Result<DocumentMut, ConfigError> {
    content
        .parse::<DocumentMut>()
        .map_err(|error| ConfigError::InvalidToml(error.to_string()))
}

#[cfg(test)]
mod default_official_tests {
    use super::*;

    #[test]
    fn default_official_matches_codex_model_persistence_format() {
        assert_eq!(
            default_official("gpt-5.6-sol", "low"),
            "model = \"gpt-5.6-sol\"\nmodel_reasoning_effort = \"low\"\n"
        );
    }
}

fn set_proxy_root(document: &mut DocumentMut, options: &LocalProxyConfig<'_>) {
    if let Some(model) = options
        .model
        .map(str::trim)
        .filter(|model| !model.is_empty())
    {
        set_root_value(document, "model", Value::from(model));
    } else {
        document.as_table_mut().remove("model");
    }
    if let Some(filename) = options.model_catalog_filename {
        set_root_value(document, "model_catalog_json", Value::from(filename));
    } else {
        document.as_table_mut().remove("model_catalog_json");
    }
    set_root_value(document, "disable_response_storage", Value::from(true));
}

fn set_root_value(document: &mut DocumentMut, key: &str, mut new_value: Value) {
    if let Some(existing) = document.get_mut(key).and_then(Item::as_value_mut) {
        *new_value.decor_mut() = existing.decor().clone();
        *existing = new_value;
        return;
    }
    document.as_table_mut().insert(key, Item::Value(new_value));
}

fn replace_local_proxy_table(
    document: &mut DocumentMut,
    options: &LocalProxyConfig<'_>,
) -> Result<(), ConfigError> {
    let mut provider = Table::new();
    provider["name"] = value(options.name);
    provider["base_url"] = value(local_base_url(options.route.port));
    provider["wire_api"] = value("responses");
    provider["supports_websockets"] = value(options.supports_websockets);
    provider["requires_openai_auth"] = value(options.requires_openai_auth);
    set_proxy_auth(&mut provider, options);
    provider["http_headers"] = Item::Value(Value::InlineTable(proxy_headers()));
    model_providers_mut(document)?.insert(LOCAL_PROXY_PROVIDER_ID, Item::Table(provider));
    Ok(())
}

fn set_proxy_auth(provider: &mut Table, options: &LocalProxyConfig<'_>) {
    if options.requires_openai_auth {
        provider["experimental_bearer_token"] = value(LOCAL_PROXY_TOKEN);
        return;
    }

    let mut args = Array::new();
    args.push(TOKEN_COMMAND_ARGUMENT);
    let mut auth = InlineTable::new();
    auth.insert("command", Value::from(options.token_command));
    auth.insert("args", Value::Array(args));
    auth.insert("timeout_ms", Value::from(TOKEN_COMMAND_TIMEOUT_MS));
    auth.insert(
        "refresh_interval_ms",
        Value::from(TOKEN_REFRESH_INTERVAL_MS),
    );
    provider["auth"] = Item::Value(Value::InlineTable(auth));
}

/// Marks the local proxy as an OpenAI actor so Codex exposes built-in image tools.
pub(crate) fn proxy_headers() -> InlineTable {
    let mut headers = InlineTable::new();
    headers.insert(
        LOCAL_PROXY_ACTOR_AUTHORIZATION_HEADER,
        Value::from(LOCAL_PROXY_TOKEN),
    );
    headers
}

fn model_providers_mut(document: &mut DocumentMut) -> Result<&mut Table, ConfigError> {
    if !document.as_table().contains_key("model_providers") {
        let mut providers = Table::new();
        providers.set_implicit(true);
        document["model_providers"] = Item::Table(providers);
    }
    document["model_providers"]
        .as_table_mut()
        .ok_or(ConfigError::InvalidModelProviders)
}

fn local_proxy_table(document: &DocumentMut) -> Option<&Table> {
    document
        .get("model_providers")?
        .as_table()?
        .get(LOCAL_PROXY_PROVIDER_ID)?
        .as_table()
}

fn remove_managed_root(document: &mut DocumentMut) {
    for key in MANAGED_ROOT_KEYS {
        document.as_table_mut().remove(key);
    }
}

fn remove_local_proxy_table(document: &mut DocumentMut) -> Result<(), ConfigError> {
    let Some(providers) = document.get_mut("model_providers") else {
        return Ok(());
    };
    let providers = providers
        .as_table_mut()
        .ok_or(ConfigError::InvalidModelProviders)?;
    providers.remove(LOCAL_PROXY_PROVIDER_ID);
    if providers.is_empty() {
        document.as_table_mut().remove("model_providers");
    }
    Ok(())
}

fn restore_managed_root(document: &mut DocumentMut, backup: &DocumentMut) {
    for key in MANAGED_ROOT_KEYS {
        if let Some(item) = backup.get(key) {
            document.as_table_mut().insert(key, item.clone());
        }
    }
}

fn restore_custom_provider_if_missing(
    document: &mut DocumentMut,
    backup: &DocumentMut,
) -> Result<(), ConfigError> {
    let Some(custom) = backup
        .get("model_providers")
        .and_then(Item::as_table)
        .and_then(|providers| providers.get("custom"))
        .cloned()
    else {
        return Ok(());
    };
    let providers = model_providers_mut(document)?;
    if !providers.contains_key("custom") {
        providers.insert("custom", custom);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    pub(super) fn proxy_options<'a>() -> LocalProxyConfig<'a> {
        LocalProxyConfig {
            route: ProxyRoute {
                port: LOCAL_PROXY_PORT,
                use_openai: false,
                backup: None,
            },
            name: "DeepSeek",
            model: Some("deepseek-chat"),
            model_catalog_filename: Some("codex-switch-model-catalog.json"),
            requires_openai_auth: false,
            supports_websockets: false,
            token_command: r"C:\Program Files\Remote AI\csw.exe",
        }
    }

    #[test]
    fn proxy_update_preserves_user_format_and_unknown_settings() {
        let source = r#"# User setting
model = "gpt-5.6-sol" # Keep my model note
notify = ["done"]

[features]
js_repl = true
"#;

        let updated = apply_local_proxy(source, &proxy_options()).unwrap();

        assert!(updated.starts_with("# User setting\n"), "{updated}");
        assert!(updated.contains("notify = [\"done\"]"));
        assert!(updated.contains("[features]\njs_repl = true"));
        assert!(updated.contains("model = \"deepseek-chat\""));
        assert!(updated.contains("# Keep my model note"));
        assert!(updated.contains("[model_providers.codex-switch-local]"));
        updated.parse::<DocumentMut>().unwrap();
    }

    #[test]
    fn restoring_proxy_config_forces_the_official_provider() {
        let current = apply_local_proxy("notify = [\"done\"]\n", &proxy_options()).unwrap();

        let restored = restore_official(&current, None, None).unwrap();
        let document = restored.parse::<DocumentMut>().unwrap();

        assert_eq!(document["model_provider"].as_str(), Some("openai"));
        assert_eq!(document["notify"][0].as_str(), Some("done"));
        assert!(is_official_compatibility_provider(&document));
        assert!(!contains_local_proxy(&restored));
    }

    #[test]
    fn restoring_uses_backed_up_model_and_keeps_current_user_edits() {
        let backup = "model = \"gpt-5.5\"\n\n[features]\njs_repl = true\n";
        let current = apply_local_proxy(backup, &proxy_options())
            .unwrap()
            .replace("js_repl = true", "js_repl = false");

        let restored = restore_official(&current, Some(backup), None).unwrap();
        let document = restored.parse::<DocumentMut>().unwrap();

        assert_eq!(document["model_provider"].as_str(), Some("openai"));
        assert_eq!(document["model"].as_str(), Some("gpt-5.5"));
        assert_eq!(document["features"]["js_repl"].as_bool(), Some(false));
    }

    #[test]
    fn restoring_can_force_the_official_model() {
        let backup = "model = \"gpt-5.5\"\n";
        let current = apply_local_proxy(backup, &proxy_options()).unwrap();

        let restored = restore_official(&current, Some(backup), Some("gpt-5.6-sol")).unwrap();
        let document = restored.parse::<DocumentMut>().unwrap();

        assert_eq!(document["model_provider"].as_str(), Some("openai"));
        assert_eq!(document["model"].as_str(), Some("gpt-5.6-sol"));
    }
}
