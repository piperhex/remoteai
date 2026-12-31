//! AgentHub's two image selections are independent of chat and the external proxy.
use super::*;
use crate::{codex_gui::GuiState, commands, storage::write_json_atomic};
use serde::Deserialize;

#[path = "gui_image_catalog.rs"]
mod catalog;
#[path = "gui_image_routing.rs"]
mod routing;
#[path = "gui_image_tool.rs"]
mod tool;
pub(super) use catalog::model_catalog;
pub(crate) use catalog::restore_catalog;
pub(super) use routing::forward;
pub(crate) use routing::input_enabled;
pub(crate) use tool::ImageTool;

static SETTINGS_LOCK: Mutex<()> = Mutex::new(());

#[derive(Debug, Default, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum ImageSelection {
    #[default]
    Chat,
    Account {
        id: String,
    },
    OfficialModel {
        id: String,
        model: String,
    },
    Provider {
        id: String,
        model: String,
    },
}

#[derive(Debug, Serialize)]
struct ImageAccount {
    id: String,
    email: String,
    plan: String,
}

/// Only display metadata crosses the remote control boundary, never endpoints or credentials.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ImageProvider {
    id: String,
    name: String,
    models: Vec<String>,
    image_input_models: Vec<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ImageSettings {
    selection: Option<ImageSelection>,
    accounts: Vec<ImageAccount>,
    input_selection: Option<ImageSelection>,
    input_accounts: Vec<ImageAccount>,
    providers: Vec<ImageProvider>,
    tool_disabled: bool,
}

#[derive(Debug, thiserror::Error)]
pub(super) enum SettingsError {
    #[error("client.imageGeneration.load")]
    Load,
    #[error("client.imageGeneration.save")]
    Save,
    #[error("client.imageGeneration.unavailable")]
    Unavailable,
    #[error("client.imageGeneration.inputUnavailable")]
    InputUnavailable,
    #[error("client.imageGeneration.modelsError")]
    Models,
}

fn unavailable(route: ImageRouteKind) -> SettingsError {
    match route {
        ImageRouteKind::Input => SettingsError::InputUnavailable,
        ImageRouteKind::Output => SettingsError::Unavailable,
    }
}

fn settings_path<R: Runtime>(
    app: &tauri::AppHandle<R>,
    route: ImageRouteKind,
) -> Result<PathBuf, SettingsError> {
    let name = match route {
        ImageRouteKind::Input => "codex-gui-image-input-account.json",
        ImageRouteKind::Output => "codex-gui-image-account.json",
    };
    app.path()
        .app_data_dir()
        .map(|root| root.join(name))
        .map_err(|_| SettingsError::Load)
}

fn load<R: Runtime>(
    app: &tauri::AppHandle<R>,
    route: ImageRouteKind,
) -> Result<ImageSelection, SettingsError> {
    let path = settings_path(app, route)?;
    let _guard = SETTINGS_LOCK.lock().map_err(|_| SettingsError::Load)?;
    match fs::read(path) {
        Ok(bytes) => {
            let selection = serde_json::from_slice(&bytes).map_err(|_| SettingsError::Load)?;
            validate_shape(&selection, route)?;
            Ok(selection)
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(ImageSelection::Chat),
        Err(_) => Err(SettingsError::Load),
    }
}

fn save(path: &Path, selection: &ImageSelection) -> Result<(), SettingsError> {
    let value = serde_json::to_value(selection).map_err(|_| SettingsError::Save)?;
    let _guard = SETTINGS_LOCK.lock().map_err(|_| SettingsError::Save)?;
    write_json_atomic(path, &value).map_err(|_| SettingsError::Save)
}

fn eligible(account: &AccountSummary) -> bool {
    account.account_source == "codex" && account.local_proxy_compatible
}

fn image_account(account: &AccountSummary) -> ImageAccount {
    ImageAccount {
        id: account.id.clone(),
        email: account.email.clone(),
        plan: account.plan.clone(),
    }
}

// Account IDs are the first 12 SHA-256 bytes in account_fields. Never join an arbitrary IPC or file value.
fn valid_account_id(id: &str) -> bool {
    id.len() == 24 && id.bytes().all(|byte| byte.is_ascii_hexdigit())
}

fn valid_model(model: &str) -> bool {
    crate::codex_gui::model_settings::validate_model(model).is_ok()
}

fn validate_shape(selection: &ImageSelection, route: ImageRouteKind) -> Result<(), SettingsError> {
    let valid = match selection {
        ImageSelection::Chat => true,
        ImageSelection::Account { id } => valid_account_id(id),
        ImageSelection::OfficialModel { id, model } => {
            route == ImageRouteKind::Input && valid_account_id(id) && valid_model(model)
        }
        ImageSelection::Provider { id, model } => {
            !id.is_empty()
                && id
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
                && valid_model(model)
        }
    };
    valid.then_some(()).ok_or_else(|| unavailable(route))
}

fn validate_account(paths: &Paths, id: &str, route: ImageRouteKind) -> Result<(), SettingsError> {
    if !valid_account_id(id) {
        return Err(unavailable(route));
    }
    let auth = commands::load_validated_managed_auth(paths, id).map_err(|_| unavailable(route))?;
    let purpose = match route {
        ImageRouteKind::Input => OfficialCredentialPurpose::ImageInput,
        ImageRouteKind::Output => OfficialCredentialPurpose::ImageGeneration,
    };
    if !image_auth_supports_purpose(&auth, purpose)
        || !account_fields(&auth).is_ok_and(|(_, _, _, actual)| actual == id)
    {
        return Err(unavailable(route));
    }
    Ok(())
}

fn available_models(
    provider: &ProviderProfile,
    route: ImageRouteKind,
) -> impl Iterator<Item = &String> {
    let managed = crate::antigravity_accounts::is_id(&provider.id);
    let models: &[String] = match route {
        ImageRouteKind::Input => &provider.image_input_models,
        ImageRouteKind::Output if !provider_request_options::uses_full_url(provider) => {
            &provider.models
        }
        ImageRouteKind::Output => &[],
    };
    models.iter().filter(move |name| {
        !managed || gemini_upstream::is_image_model(name) == (route == ImageRouteKind::Output)
    })
}

fn image_providers(paths: &Paths) -> Result<Vec<ImageProvider>, SettingsError> {
    let mut profiles = providers::list_provider_profiles(paths).map_err(|_| SettingsError::Load)?;
    profiles
        .extend(crate::antigravity_accounts::providers(paths).map_err(|_| SettingsError::Load)?);
    profiles.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(profiles
        .into_iter()
        .filter(|p| providers::ensure_not_local_proxy_base_url(&p.base_url).is_ok())
        .map(|p| {
            let models = |route| {
                available_models(&p, route)
                    .filter(|name| valid_model(name))
                    .cloned()
                    .collect()
            };
            ImageProvider {
                models: models(ImageRouteKind::Output),
                image_input_models: models(ImageRouteKind::Input),
                id: p.id,
                name: p.name,
            }
        })
        .collect())
}

fn tool_disabled(config: &str) -> bool {
    let Ok(document) = config.parse::<toml_edit::DocumentMut>() else {
        return false;
    };
    let Some(features) = document
        .get("features")
        .and_then(toml_edit::Item::as_table_like)
    else {
        return false;
    };
    features
        .get("image_generation")
        .or_else(|| features.get("imagegenext"))
        .and_then(toml_edit::Item::as_bool)
        == Some(false)
}

fn read_settings<R: Runtime>(app: tauri::AppHandle<R>) -> Result<ImageSettings, SettingsError> {
    // A damaged selection can be replaced in settings. Routing still fails closed.
    let selection = load(&app, ImageRouteKind::Output).ok();
    let input_selection = load(&app, ImageRouteKind::Input).ok();
    let providers = image_providers(&resolve_paths(&app).map_err(|_| SettingsError::Load)?)?;
    let disabled = crate::codex_home::gui_home(&app)
        .ok()
        .and_then(|root| fs::read_to_string(root.join("config.toml")).ok())
        .is_some_and(|config| tool_disabled(&config));
    let all = commands::list_accounts_blocking(app).map_err(|_| SettingsError::Load)?;
    let compatible = all.iter().filter(|a| eligible(a));
    Ok(ImageSettings {
        selection,
        input_selection,
        providers,
        input_accounts: compatible.clone().map(image_account).collect(),
        accounts: compatible
            .filter(|a| !a.agent_identity)
            .map(image_account)
            .collect(),
        tool_disabled: disabled,
    })
}

fn set_selection<R: Runtime>(
    app: tauri::AppHandle<R>,
    selection: ImageSelection,
    route: ImageRouteKind,
) -> Result<ImageSelection, SettingsError> {
    routing::resolve(&app, &selection, route)?;
    if let ImageSelection::OfficialModel { id, model } = &selection {
        let state = app
            .try_state::<GuiState>()
            .ok_or(SettingsError::InputUnavailable)?;
        let models = state
            .proxy
            .image_input_models
            .lock()
            .map_err(|_| SettingsError::Models)?;
        if !models.get(id).is_some_and(|list| list.contains(model)) {
            return Err(SettingsError::InputUnavailable);
        }
    }
    save(&settings_path(&app, route)?, &selection)?;
    Ok(selection)
}

/// Only an explicit expansion requests this account's own catalog. Do not use backup or chat models.
pub(super) fn official_inputs<R: Runtime>(
    app: tauri::AppHandle<R>,
    id: String,
) -> Result<Vec<String>, SettingsError> {
    let paths = resolve_paths(&app).map_err(|_| SettingsError::Load)?;
    validate_account(&paths, &id, ImageRouteKind::Input)?;
    let state = app.try_state::<GuiState>().ok_or(SettingsError::Models)?;
    let version = crate::official_models::model_client_version(&paths);
    let payload = forward_official_upstream(OfficialForwardRequest {
        app: &app,
        method: &Method::Get,
        url: &format!("/v1/models?client_version={version}"),
        headers: &[],
        body: Vec::new(),
        model: providers::DEFAULT_OFFICIAL_MODEL,
        session_id: None,
        account_id_override: Some(&id),
    })
    .map_err(|_| SettingsError::Models)?;
    let response =
        parse_official_model_catalog_payload(payload).map_err(|_| SettingsError::Models)?;
    let mut models =
        crate::official_models::catalog_from_value(&response.catalog).image_input_models;
    models.retain(|name| valid_model(name));
    state
        .proxy
        .image_input_models
        .lock()
        .map_err(|_| SettingsError::Models)?
        .insert(id, models.clone());
    Ok(models)
}

#[tauri::command]
pub(crate) async fn codex_gui_image_input_models<R: Runtime>(
    app: tauri::AppHandle<R>,
    id: String,
) -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || official_inputs(app, id))
        .await
        .map_err(|_| SettingsError::Models.to_string())?
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub(crate) async fn codex_gui_image_settings<R: Runtime>(
    app: tauri::AppHandle<R>,
) -> Result<ImageSettings, String> {
    tauri::async_runtime::spawn_blocking(move || read_settings(app))
        .await
        .map_err(|_| SettingsError::Load.to_string())?
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub(crate) async fn codex_gui_set_image_account<R: Runtime>(
    app: tauri::AppHandle<R>,
    selection: ImageSelection,
) -> Result<ImageSelection, String> {
    tauri::async_runtime::spawn_blocking(move || {
        set_selection(app, selection, ImageRouteKind::Output)
    })
    .await
    .map_err(|_| SettingsError::Save.to_string())?
    .map_err(|error| error.to_string())
}

// A separate operation prevents an older host from treating input writes as output writes.
#[tauri::command]
pub(crate) async fn codex_gui_set_image_input_account<R: Runtime>(
    app: tauri::AppHandle<R>,
    selection: ImageSelection,
) -> Result<ImageSelection, String> {
    let host = app.clone();
    let saved = tauri::async_runtime::spawn_blocking(move || {
        set_selection(host, selection, ImageRouteKind::Input)
    })
    .await
    .map_err(|_| SettingsError::Save.to_string())?
    .map_err(|error| error.to_string())?;
    refresh_input_capability(app).await;
    Ok(saved)
}

// The selection has already been persisted. A slow CLI must not turn a successful save
// into a remote timeout. Serializing refreshes ensures the last change wins.
async fn refresh_input_capability<R: Runtime>(app: tauri::AppHandle<R>) {
    let refresh = tauri::async_runtime::spawn(async move {
        let Some(state) = app.try_state::<GuiState>() else {
            return;
        };
        let _guard = state.proxy.image_input_refresh.lock().await;
        if let Ok(home) = crate::codex_home::gui_home(&app) {
            state.refresh_image_input(home).await;
        }
    });
    // Dropping the join handle detaches the task without interrupting its RPC.
    let _ = tokio::time::timeout(std::time::Duration::from_secs(2), refresh).await;
}

#[cfg(test)]
#[path = "gui_images_tests.rs"]
mod tests;
