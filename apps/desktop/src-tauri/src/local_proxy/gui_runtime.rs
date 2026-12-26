//! Private GUI transport. External proxy lifecycle and speed never mutate this state.
use super::gui_speed::GuiRequestSpeed;
pub(crate) use super::responses_ws::{PendingSteer, RetryBudget};
use super::*;
use crate::codex_gui::{account_selection, GuiState};

#[derive(Default)]
pub(crate) struct GuiProxyRuntime {
    listener: Mutex<Option<ProxyRuntime>>,
    pub(super) steering: responses_ws::Registry,
    pub(crate) retry_budgets: responses_ws::LiveBudgets,
    pub(super) speeds: gui_speed::SpeedStore,
    pub(super) image_errors: super::gui_image_errors::ImageErrors,
    pub(super) image_input_models: Mutex<HashMap<String, Vec<String>>>,
    pub(super) image_input_refresh: tokio::sync::Mutex<()>,
}

#[derive(Debug, thiserror::Error)]
pub(crate) enum GuiProxyError {
    #[error("Codex GUI 连接暂时不可用，请重试。")]
    Unavailable,
    #[error("当前账户暂不支持加速模式。")]
    FastModeUnavailable,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct GuiRequestSettings {
    thread_id: Option<String>,
    speed: GuiRequestSpeed,
    fast_mode_enabled: bool,
    fast_mode_available: bool,
}

/// Called on the GUI preparation worker; binding never blocks the window thread.
pub(crate) fn ensure_started<R: Runtime>(
    app: &tauri::AppHandle<R>,
) -> Result<String, GuiProxyError> {
    let state = app.state::<GuiState>();
    let mut listener = state
        .proxy
        .listener
        .lock()
        .map_err(|_| GuiProxyError::Unavailable)?;
    if listener.is_none() {
        *listener = Some(start_listener(app.clone())?);
    }
    let address = listener
        .as_ref()
        .and_then(|runtime| runtime.server.server_addr().to_ip())
        .ok_or(GuiProxyError::Unavailable)?;
    Ok(format!("http://{address}/codex-gui/v1"))
}

fn start_listener<R: Runtime>(app: tauri::AppHandle<R>) -> Result<ProxyRuntime, GuiProxyError> {
    let server =
        Arc::new(Server::http((LOCAL_PROXY_HOST, 0)).map_err(|_| GuiProxyError::Unavailable)?);
    let incoming = Arc::clone(&server);
    let handle = thread::Builder::new()
        .name("codex-gui-proxy".into())
        .spawn(move || {
            for request in incoming.incoming_requests() {
                let app = app.clone();
                let listener = Arc::downgrade(&incoming);
                if let Err(error) = thread::Builder::new()
                    .name("codex-gui-request".into())
                    .spawn(move || serve_request(app, request, RequestOrigin::Gui, listener))
                {
                    log_proxy_error!("Could not start GUI request worker: {error}");
                }
            }
        })
        .map_err(|_| GuiProxyError::Unavailable)?;
    Ok(ProxyRuntime {
        server,
        handle: Some(handle),
    })
}

/// Stop only the GUI listener, on a worker during application shutdown.
pub(crate) fn shutdown<R: Runtime>(app: &tauri::AppHandle<R>) {
    let state = app.state::<GuiState>();
    let runtime = match state.proxy.listener.lock() {
        Ok(mut listener) => listener.take(),
        Err(_) => {
            log_proxy_error!("Could not lock GUI listener during shutdown");
            return;
        }
    };
    if let Some(runtime) = runtime {
        stop_proxy_runtime(runtime);
    }
}

pub(super) fn service_tier<R: Runtime>(
    app: &tauri::AppHandle<R>,
    thread_id: Option<&str>,
) -> ProxyServiceTier {
    // Anonymous traffic (for example a help request) must never use the new-chat draft.
    let Some(id) = thread_id else {
        return ProxyServiceTier::Default;
    };
    gui_speed::access(app, Some(id), None)
        .unwrap_or_default()
        .service_tier()
}

fn fast_mode_available<R: Runtime>(app: &tauri::AppHandle<R>) -> Result<bool, GuiProxyError> {
    use account_selection::GuiAccountSelection;
    let selection = account_selection::read(app).map_err(|_| GuiProxyError::Unavailable)?;
    let available = match selection {
        GuiAccountSelection::Account(_) => true,
        GuiAccountSelection::Provider(id) => {
            let paths = resolve_paths(app).map_err(|_| GuiProxyError::Unavailable)?;
            providers::read_provider(&paths, &id)
                .map(|provider| provider.fast_mode_enabled)
                .unwrap_or(false)
        }
        GuiAccountSelection::Aggregate(id) => {
            let paths = resolve_paths(app).map_err(|_| GuiProxyError::Unavailable)?;
            crate::aggregate_api::read_config(&paths, &id)
                .and_then(|config| crate::aggregate_api::member_profiles(&paths, &config))
                .map(|profiles| profiles.iter().all(|provider| provider.fast_mode_enabled))
                .unwrap_or(false)
        }
        GuiAccountSelection::None => false,
    };
    Ok(available)
}

fn settings<R: Runtime>(
    app: &tauri::AppHandle<R>,
    thread_id: Option<String>,
    update: Option<GuiRequestSpeed>,
) -> Result<GuiRequestSettings, GuiProxyError> {
    let available = fast_mode_available(app)?;
    if !available && update.is_some_and(|speed| speed != GuiRequestSpeed::Normal) {
        return Err(GuiProxyError::FastModeUnavailable);
    }
    let speed = gui_speed::access(app, thread_id.as_deref(), update)?;
    let current = GuiRequestSettings {
        thread_id,
        speed,
        fast_mode_enabled: speed != GuiRequestSpeed::Normal,
        fast_mode_available: available,
    };
    if update.is_some() {
        crate::codex_gui::web::publish(app, "codex-gui-request-settings-changed", &current);
    }
    Ok(current)
}

#[tauri::command]
pub(crate) async fn codex_gui_request_settings<R: Runtime>(
    app: tauri::AppHandle<R>,
    thread_id: Option<String>,
) -> Result<GuiRequestSettings, String> {
    tauri::async_runtime::spawn_blocking(move || settings(&app, thread_id, None))
        .await
        .map_err(|_| GuiProxyError::Unavailable.to_string())?
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub(crate) async fn codex_gui_set_request_speed<R: Runtime>(
    app: tauri::AppHandle<R>,
    speed: GuiRequestSpeed,
    thread_id: Option<String>,
) -> Result<GuiRequestSettings, String> {
    tauri::async_runtime::spawn_blocking(move || settings(&app, thread_id, Some(speed)))
        .await
        .map_err(|_| GuiProxyError::Unavailable.to_string())?
        .map_err(|error| error.to_string())
}
