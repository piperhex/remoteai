fn target_uses_provider(target: Option<&ImageModelTarget>, provider_id: &str) -> bool {
    matches!(
        target,
        Some(ImageModelTarget::Provider { provider_id: selected, .. }) if selected == provider_id
    )
}

pub(crate) fn apply_local_proxy_config_for_state<R: Runtime>(
    app: &tauri::AppHandle<R>,
) -> Result<(), String> {
    restore_local_proxy_config_for_state(app)?;
    for paths in crate::storage::resolve_enabled_paths(app)? {
        refresh_codex_models_for_current_target(&paths);
    }
    Ok(())
}

/// Startup restores routing files without requesting fresh model metadata.
pub(crate) fn restore_local_proxy_config_for_state<R: Runtime>(
    app: &tauri::AppHandle<R>,
) -> Result<(), String> {
    for paths in crate::storage::resolve_enabled_paths(app)? {
        apply_local_proxy_config_for_paths(&paths)?;
    }
    Ok(())
}

pub(crate) fn apply_local_proxy_config_for_paths(paths: &Paths) -> Result<(), String> {
    let state = try_read_state(paths)?;
    // Hot provider switches leave the selected login file alone. A full
    // restore also needs to prepare it for a newly enabled Codex home.
    if state.local_proxy_openai_auth_account_id.is_some()
        && (state.active_provider_group.is_some() || state.active_provider_id.is_some())
    {
        sync_local_proxy_openai_auth_for_state(paths, &state)?;
    }
    if let Some(group) = state.active_provider_group.as_deref() {
        let providers = provider_group_profiles(paths, group)?;
        return write_provider_group_local_proxy_config(paths, group, &providers);
    }
    if let Some(id) = state.active_provider_id.as_deref() {
        if crate::aggregate_api::is_active_id(id) {
            let config = crate::aggregate_api::read_active_config(paths, id)?;
            let profiles = crate::aggregate_api::member_profiles(paths, &config)?;
            let profile = crate::aggregate_api::logical_profile(&config, &profiles)?;
            return write_provider_local_proxy_config(paths, &profile);
        }
        let provider = read_provider(paths, id)?;
        ensure_not_local_proxy_base_url(&provider.base_url)?;
        write_provider_local_proxy_config(paths, &provider)
    } else {
        write_official_local_proxy_config(paths)
    }
}

#[tauri::command]
pub(crate) async fn set_provider_auto_switch_enabled<R: Runtime>(
    app: tauri::AppHandle<R>,
    id: String,
    enabled: bool,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || set_fallback_provider(app, id, enabled))
        .await
        .map_err(|error| format!("Provider switch task failed: {error}"))?
}

fn set_fallback_provider<R: Runtime>(
    app: tauri::AppHandle<R>,
    id: String,
    enabled: bool,
) -> Result<(), String> {
    let paths = resolve_paths(&app)?;
    let provider = read_provider(&paths, &id)?;
    if provider.kind != ProviderKind::Custom {
        return Err("Automatic fallback is only available for third-party Providers".to_string());
    }

    let change = crate::storage::update_state(&paths, |state| {
        if !enabled && state.auto_switch_provider_id.as_deref() != Some(&id) {
            return Ok(None);
        }
        let original = state.clone();
        state.auto_switch_provider_id = enabled.then_some(id);
        Ok(Some((original, state.clone())))
    })?;
    if let Some((original, state)) = change {
        refresh_official_route(&app, &paths, &original, &state)?;
        emit_providers_changed(&app)?;
    }
    Ok(())
}

/// Re-evaluate the external Codex provider when a secondary route (images
/// or a fallback) changes. Leave unrelated provider and Agent Hub files alone.
pub(crate) fn refresh_official_route<R: Runtime>(
    app: &tauri::AppHandle<R>,
    paths: &Paths,
    before: &ManagerStateFile,
    after: &ManagerStateFile,
) -> Result<(), String> {
    use crate::local_proxy::{is_running, official_login::eligible};
    if !is_running()
        || eligible(paths, before) == eligible(paths, after)
        || !crate::claude_code::should_write_codex_for_app(app)?
    {
        return Ok(());
    }
    if let Err(error) = restore_local_proxy_config_for_state(app) {
        // The config write can wait on SQLite. Keep any account or route
        // changes made by another worker in the meantime.
        crate::storage::update_state(paths, |state| {
            if state.auto_switch_provider_id == after.auto_switch_provider_id {
                state.auto_switch_provider_id.clone_from(&before.auto_switch_provider_id);
            }
            if state.image_input_target == after.image_input_target {
                state.image_input_target.clone_from(&before.image_input_target);
            }
            if state.image_output_target == after.image_output_target {
                state.image_output_target.clone_from(&before.image_output_target);
                state.image_generation_account_id.clone_from(&before.image_generation_account_id);
            }
            Ok(())
        })?;
        restore_local_proxy_config_for_state(app)?;
        return Err(error);
    }
    refresh_official_codex_models();
    Ok(())
}

pub(crate) fn ensure_local_proxy_compatible_for_state(paths: &Paths) -> Result<(), String> {
    let state = read_state(paths);
    validate_local_proxy_openai_auth_account(
        paths,
        state.local_proxy_openai_auth_account_id.as_deref(),
    )?;
    if state.active_provider_id.is_some() || state.active_provider_group.is_some() {
        return Ok(());
    }
    let Some(account_id) = state.active_account_id.as_deref() else {
        return Ok(());
    };
    let auth = read_json(&managed_auth_path(paths, account_id))?;
    validate_official_auth_for_local_proxy(&auth)
}

pub(crate) fn activate_provider_for_sync<R: Runtime>(
    app: &tauri::AppHandle<R>,
    paths: &Paths,
    id: &str,
) -> Result<bool, String> {
    let provider = read_provider(paths, id)?;
    ensure_not_local_proxy_base_url(&provider.base_url)?;
    if provider.kind != ProviderKind::OpenAi
        && provider.api_key.trim().is_empty()
        && !crate::antigravity_provider::allows_missing_api_key(&provider)
        && !crate::preset_provider::allows_missing_api_key(&provider)
    {
        return Ok(false);
    }
    if !crate::local_proxy::is_running() {
        return Ok(false);
    }

    let original_state = try_read_state(paths)?;
    let targets = crate::storage::resolve_enabled_paths(app)?;
    for target in &targets {
        backup_codex_config_if_needed(
            target,
            original_state.active_provider_id.is_none()
                && original_state.active_provider_group.is_none(),
        )?;
    }
    let mut state = original_state.clone();
    state.active_provider_id = Some(provider.id.clone());
    state.active_provider_group = None;
    state.active_account_id = None;
    change_concurrent_account_routing(&mut state, false, "synced Provider activation");
    write_state(paths, &state)?;
    let config_result = targets
        .iter()
        .try_for_each(|target| write_provider_local_proxy_config(target, &provider));
    if let Err(error) = config_result {
        if let Err(rollback_error) = restore_provider_activation_state(
            paths,
            original_state,
            "synced Provider activation rollback",
        ) {
            eprintln!("failed to restore synced Provider state: {rollback_error}");
        }
        return Err(error);
    }
    for target in &targets {
        refresh_codex_models_best_effort(target, &provider);
    }
    Ok(true)
}

pub(crate) fn cleanup_stale_local_proxy_config<R: Runtime>(
    app: &tauri::AppHandle<R>,
) -> Result<(), String> {
    if !crate::claude_code::should_write_codex_for_app(app)? {
        return Ok(());
    }
    for paths in crate::storage::resolve_enabled_paths(app)? {
        cleanup_non_proxy_provider_state(&paths)?;
    }
    Ok(())
}

fn cleanup_non_proxy_provider_state(paths: &Paths) -> Result<(), String> {
    let mut state = try_read_state(paths)?;
    let has_managed_proxy_config = if paths.current_config.exists() {
        let current = fs::read_to_string(&paths.current_config)
            .map_err(|error| format!("Failed to read Codex config: {error}"))?;
        config_contains_local_proxy(&current)
    } else {
        false
    };
    if state.active_provider_id.is_none()
        && state.active_provider_group.is_none()
        && !has_managed_proxy_config
    {
        return repair_official_conversation_provider(paths);
    }
    restore_official_config(paths)?;
    state.active_provider_id = None;
    state.active_provider_group = None;
    state.local_proxy_enabled = false;
    write_state(paths, &state)
}

fn repair_official_conversation_provider(paths: &Paths) -> Result<(), String> {
    if !paths.current_config.exists() {
        return Ok(());
    }
    let current = fs::read_to_string(&paths.current_config)
        .map_err(|error| format!("Failed to read Codex config: {error}"))?;
    let repaired = codex_config::ensure_official_provider_compatibility(&current)
        .map_err(|error| error.to_string())?;
    write_text_if_changed(&paths.current_config, &repaired).map(|_| ())
}

pub(crate) fn restore_official_config(paths: &Paths) -> Result<(), String> {
    restore_official_config_with_model(paths, None)
}

pub(crate) fn restore_default_official_config(paths: &Paths) -> Result<(), String> {
    restore_official_config_with_model(paths, Some(DEFAULT_OFFICIAL_MODEL))
}

fn restore_official_config_with_model(paths: &Paths, model: Option<&str>) -> Result<(), String> {
    let _guard = crate::local_proxy::websocket_settings::config_guard()?;
    let backup = read_config_if_present(&paths.config_backup)?;
    let current = read_config_if_present(&paths.current_config)?;
    let source = current.as_deref().or(backup.as_deref()).unwrap_or_default();
    let official_config = codex_config::restore_official(source, backup.as_deref(), model)
        .map_err(|error| error.to_string())?;
    write_text_if_changed(&paths.current_config, &official_config)?;
    if backup.is_some() {
        fs::remove_file(&paths.config_backup)
            .map_err(|error| format!("Failed to clear Codex config backup: {error}"))?;
    }
    Ok(())
}

fn provider_path(paths: &Paths, id: &str) -> PathBuf {
    paths.providers.join(format!("{id}.json"))
}

fn provider_field_modified_at_path(paths: &Paths, id: &str) -> PathBuf {
    paths.providers.join(format!("{id}.field-modified-at.json"))
}

pub(crate) fn list_provider_profiles(paths: &Paths) -> Result<Vec<ProviderProfile>, String> {
    fs::create_dir_all(&paths.providers)
        .map_err(|error| format!("Failed to create provider store: {error}"))?;

    let mut providers = Vec::new();
    for entry in fs::read_dir(&paths.providers)
        .map_err(|error| format!("Failed to read provider store: {error}"))?
    {
        let entry = entry.map_err(|error| error.to_string())?;
        if !entry.path().is_file() {
            continue;
        }
        if entry.path().extension().and_then(|value| value.to_str()) != Some("json")
            || entry
                .file_name()
                .to_string_lossy()
                .ends_with(".field-modified-at.json")
        {
            continue;
        }
        providers.push(read_provider_file(entry.path())?);
    }
    providers.sort_by(|left, right| left.id.cmp(&right.id));
    Ok(providers)
}
