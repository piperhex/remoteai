//! Read-only per-conversation usage for the GUI. Never initiate account selection or quota refreshes.
use super::{
    settings, AutoSwitchError, GuiAccountSelection, GuiAutoSwitchMode, SelectionSnapshot, ROUTING,
};
use std::{sync::Mutex, time::Instant};
use tauri::{AppHandle, Manager, Runtime};

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ConcurrentUsage {
    pub(crate) selection: GuiAccountSelection,
    pub(super) disabled_account_ids: Vec<String>,
    pub(super) fallback_provider_id: Option<String>,
}

/// Read only the selected conversation, without changing the scheduler or refreshing candidates.
pub(crate) fn concurrent_usage<R: Runtime>(
    app: &AppHandle<R>,
    seed: &SelectionSnapshot,
    thread_id: Option<&str>,
) -> Result<Option<ConcurrentUsage>, String> {
    let settings = settings::read(app).map_err(|error| error.to_string())?;
    if !settings.enabled
        || settings.mode != GuiAutoSwitchMode::Concurrent
        || matches!(
            seed.selection,
            GuiAccountSelection::Provider(_) | GuiAccountSelection::Aggregate(_)
        )
    {
        return Ok(None);
    }
    let assigned = if let Some(session) = thread_id {
        let root = app
            .path()
            .app_data_dir()
            .map_err(|error| error.to_string())?;
        let states = ROUTING
            .get_or_init(Mutex::default)
            .lock()
            .map_err(|_| AutoSwitchError::Storage.to_string())?;
        states
            .get(&root)
            .filter(|state| state.selection_revision == seed.revision)
            .and_then(|state| state.scheduler.selection(session, Instant::now()))
            .cloned()
    } else {
        None
    };
    let enabled = |id: &str| settings.account_rule(id).is_none_or(|rule| rule.enabled);
    let selection = match assigned {
        Some(GuiAccountSelection::Account(id)) if enabled(&id) => GuiAccountSelection::Account(id),
        Some(GuiAccountSelection::Provider(id))
            if settings.fallback_provider_id.as_ref() == Some(&id) =>
        {
            GuiAccountSelection::Provider(id)
        }
        _ => match &seed.selection {
            GuiAccountSelection::Account(id) if enabled(id) => seed.selection.clone(),
            _ => GuiAccountSelection::None,
        },
    };
    Ok(Some(ConcurrentUsage {
        selection,
        disabled_account_ids: settings
            .accounts
            .into_iter()
            .filter(|rule| !rule.enabled)
            .map(|rule| rule.account_id)
            .collect(),
        fallback_provider_id: settings.fallback_provider_id,
    }))
}
