//! Select the image tool before Codex builds the model's tool list. Only the proxy
//! handles credentials and authorizes an actual generation or edit request.
use super::*;
use crate::codex_gui::account_selection::{self, GuiAccountSelection};

/// An eligible route inherits the user's feature flags and the model's capabilities.
/// Never force-enable a tool disabled by Codex, a project, or the user.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) enum ImageTool {
    #[default]
    Inherit,
    Disabled,
}

impl ImageTool {
    /// Read a single selected account on a worker. No quota refresh, scheduler mutation,
    /// or cross-account credential import is needed to prepare a conversation.
    pub(crate) async fn for_thread<R: Runtime>(
        app: &tauri::AppHandle<R>,
        thread_id: Option<&str>,
    ) -> Self {
        let app = app.clone();
        let thread_id = thread_id.map(str::to_owned);
        tauri::async_runtime::spawn_blocking(move || {
            // Unreadable or stale targets must not expose a different account's tools
            // or prevent text-only conversations from opening.
            resolve(&app, thread_id.as_deref()).unwrap_or(Self::Disabled)
        })
        .await
        .unwrap_or(Self::Disabled)
    }
}

fn resolve<R: Runtime>(
    app: &tauri::AppHandle<R>,
    thread_id: Option<&str>,
) -> Result<ImageTool, SettingsError> {
    let id = match load(app, ImageRouteKind::Output)? {
        ImageSelection::Provider { .. } => return Ok(ImageTool::Inherit),
        ImageSelection::Account { id } => id,
        ImageSelection::Chat => {
            let seed = account_selection::snapshot(app).map_err(|_| SettingsError::Load)?;
            let assigned = gui_auto_switch::concurrent_usage(app, &seed, thread_id)
                .map_err(|_| SettingsError::Load)?;
            match assigned.map_or(seed.selection, |usage| usage.selection) {
                GuiAccountSelection::Account(id) => id,
                GuiAccountSelection::Provider(_) | GuiAccountSelection::Aggregate(_) => {
                    return Ok(ImageTool::Inherit);
                }
                GuiAccountSelection::None => return Ok(ImageTool::Disabled),
            }
        }
        // Model-specific official selections are only valid on the image input route.
        ImageSelection::OfficialModel { .. } => return Err(SettingsError::Unavailable),
    };
    let paths = resolve_paths(app).map_err(|_| SettingsError::Load)?;
    account_tool(&paths, &id)
}

fn account_tool(paths: &Paths, id: &str) -> Result<ImageTool, SettingsError> {
    if !valid_account_id(id) {
        return Err(SettingsError::Unavailable);
    }
    let mut auth = read_json(&managed_auth_path(paths, id)).map_err(|_| SettingsError::Load)?;
    crate::auth::canonicalize_chatgpt_auth(&mut auth).map_err(|_| SettingsError::Unavailable)?;
    let (_, auth_plan, _, actual) =
        account_fields(&auth).map_err(|_| SettingsError::Unavailable)?;
    if actual != id
        || !image_auth_supports_purpose(&auth, OfficialCredentialPurpose::ImageGeneration)
    {
        return Err(SettingsError::Unavailable);
    }
    let plan = load_usage(&usage_path(paths, id)).account_plan(auth_plan);
    Ok(if plan.trim().eq_ignore_ascii_case("free") {
        ImageTool::Disabled
    } else {
        ImageTool::Inherit
    })
}
