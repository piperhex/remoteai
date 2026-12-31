#[tauri::command]
pub(crate) async fn disable_provider<R: Runtime + 'static>(
    app: tauri::AppHandle<R>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || disable_provider_blocking(app))
        .await
        .map_err(|error| format!("Provider disable task failed: {error}"))?
}

pub(crate) fn disable_provider_blocking<R: Runtime>(
    app: tauri::AppHandle<R>,
) -> Result<(), String> {
    disable_selected_provider(app, None)
}

/// A device-specific cancel action must never disable a different provider from a stale list.
pub(crate) fn disable_selected_provider<R: Runtime>(
    app: tauri::AppHandle<R>,
    expected: Option<&str>,
) -> Result<(), String> {
    let paths = resolve_paths(&app)?;
    let original_state = try_read_state(&paths)?;
    check_provider_to_disable(&original_state, expected)?;
    let write_codex = crate::claude_code::should_write_codex_for_app(&app)?;
    if !write_codex {
        clear_selected_provider(&paths, expected)?;
    } else if crate::local_proxy::is_running() {
        let targets = crate::storage::resolve_enabled_paths(&app)?;
        for target in &targets {
            backup_codex_config_if_needed(
                target,
                original_state.active_provider_id.is_none()
                    && original_state.active_provider_group.is_none(),
            )?;
        }
        clear_selected_provider(&paths, expected)?;
        for target in &targets {
            if let Err(error) = write_official_local_proxy_config(target) {
                if let Err(rollback) = restore_disabled_provider(&paths, &original_state) {
                    eprintln!("Provider disable rollback failed: {rollback}");
                }
                return Err(error);
            }
        }
    } else {
        for target in crate::storage::resolve_enabled_paths(&app)? {
            restore_official_config(&target)?;
        }
        clear_selected_provider(&paths, expected)?;
    }
    if write_codex {
        for target in crate::storage::resolve_enabled_paths(&app)? {
            refresh_codex_models_for_current_target(&target);
        }
    }
    crate::claude_code::sync_after_switch(&app)?;
    emit_providers_changed(&app)?;
    Ok(())
}

fn check_provider_to_disable(
    state: &ManagerStateFile,
    expected: Option<&str>,
) -> Result<(), String> {
    if expected.is_some() && expected != state.active_provider_id.as_deref() {
        return Err("client.officialAccounts.credentialsChanged".to_string());
    }
    Ok(())
}

// Config backups can take time. Recheck and clear only the route in one state transaction.
fn clear_selected_provider(paths: &Paths, expected: Option<&str>) -> Result<(), String> {
    crate::storage::update_state(paths, |state| {
        check_provider_to_disable(state, expected)?;
        state.active_provider_id = None;
        state.active_provider_group = None;
        Ok(())
    })
}

fn restore_disabled_provider(paths: &Paths, original: &ManagerStateFile) -> Result<(), String> {
    crate::storage::update_state(paths, |state| {
        if state.active_provider_id.is_none()
            && state.active_provider_group.is_none()
            && state.active_account_id == original.active_account_id
            && state.concurrent_account_routing_enabled
                == original.concurrent_account_routing_enabled
        {
            state
                .active_provider_id
                .clone_from(&original.active_provider_id);
            state
                .active_provider_group
                .clone_from(&original.active_provider_group);
        }
        Ok(())
    })
}
