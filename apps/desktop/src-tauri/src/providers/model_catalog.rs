pub(crate) const CODEX_BASE_INSTRUCTIONS: &str = concat!(
    "You are Codex, a coding agent. You and the user share the same workspace ",
    "and collaborate to achieve the user's goals."
);
pub(crate) const ANTIGRAVITY_BASE_INSTRUCTIONS: &str = concat!(
    "You are a coding agent. You and the user share the same workspace ",
    "and collaborate to achieve the user's goals."
);

fn model_catalog_for_models(models: &[String], options: ModelCatalogOptions<'_>) -> Value {
    let entries = models
        .iter()
        .enumerate()
        .map(|(index, model)| {
            let model_reasoning_profile =
                reasoning_effort_profile_for_model(model, options.reasoning_profile);
            let reasoning_levels = supported_reasoning_levels_for_model(
                model,
                model_reasoning_profile,
                options.reasoning_efforts,
            );
            let model_context_window =
                options
                    .context_windows
                    .get(model)
                    .copied()
                    .unwrap_or_else(|| {
                        default_context_window_for_model(model, options.default_context_window)
                    });
            provider_model_catalog_entry(
                model,
                index,
                model_context_window,
                reasoning_levels,
                options.image_input_models.contains(model),
                options.fast_mode_enabled,
            )
        })
        .collect::<Vec<_>>();
    json!({ "models": entries })
}

pub(crate) fn supported_reasoning_levels(profile: ReasoningEffortProfile) -> Value {
    let levels = match profile {
        ReasoningEffortProfile::Standard => vec![
            json!({ "effort": "none", "description": "Disable Thinking" }),
            json!({ "effort": "high", "description": "Enabled Thinking" }),
        ],
        ReasoningEffortProfile::OpenAi => openai_reasoning_levels(false, false),
        ReasoningEffortProfile::OpenAiMax => openai_reasoning_levels(true, false),
        ReasoningEffortProfile::OpenAiUltra => openai_reasoning_levels(true, true),
        ReasoningEffortProfile::DeepSeek => vec![
            json!({ "effort": "none", "description": "Disable Thinking" }),
            json!({ "effort": "low", "description": "Low Thinking" }),
            json!({ "effort": "medium", "description": "Standard Thinking" }),
            json!({ "effort": "high", "description": "High Thinking" }),
            json!({ "effort": "xhigh", "description": "Extended Thinking" }),
            json!({ "effort": "max", "description": "Maximum Thinking" }),
        ],
    };
    Value::Array(levels)
}

pub(crate) fn supported_reasoning_levels_for_model(
    model: &str,
    fallback: ReasoningEffortProfile,
    configured: &ModelReasoningEfforts,
) -> Value {
    configured
        .get(model)
        .map(Vec::as_slice)
        .or_else(|| known_model_reasoning_efforts(model))
        .map_or_else(
            || supported_reasoning_levels(fallback),
            |efforts| Value::Array(efforts.iter().map(reasoning_level).collect()),
        )
}

/// Keep the preferred high mode when available, otherwise select a supported mode.
pub(crate) fn default_reasoning_level(levels: &Value) -> &str {
    let Some(levels) = levels.as_array() else {
        return "none";
    };
    levels
        .iter()
        .find(|level| level["effort"] == "high")
        .or_else(|| levels.last())
        .and_then(|level| level["effort"].as_str())
        .unwrap_or("none")
}

fn reasoning_level(effort: &ReasoningEffort) -> Value {
    let (effort, description) = match effort {
        ReasoningEffort::None => ("none", "Disable thinking"),
        ReasoningEffort::Low => ("low", "Fast responses with lighter reasoning"),
        ReasoningEffort::Medium => (
            "medium",
            "Balances speed and reasoning depth for everyday tasks",
        ),
        ReasoningEffort::High => ("high", "Greater reasoning depth for complex problems"),
        ReasoningEffort::Xhigh => ("xhigh", "Extra high reasoning depth for complex problems"),
        ReasoningEffort::Max => ("max", "Maximum reasoning depth for the hardest problems"),
        ReasoningEffort::Ultra => ("ultra", "Maximum reasoning with automatic task delegation"),
        ReasoningEffort::Persistent => ("persistent", "Keep working on long-running tasks"),
    };
    json!({ "effort": effort, "description": description })
}

fn openai_reasoning_levels(include_max: bool, include_ultra: bool) -> Vec<Value> {
    let mut levels = vec![
        json!({ "effort": "low", "description": "Fast responses with lighter reasoning" }),
        json!({
            "effort": "medium",
            "description": "Balances speed and reasoning depth for everyday tasks"
        }),
        json!({ "effort": "high", "description": "Greater reasoning depth for complex problems" }),
        json!({
            "effort": "xhigh",
            "description": "Extra high reasoning depth for complex problems"
        }),
    ];
    if include_max {
        levels.push(json!({
            "effort": "max",
            "description": "Maximum reasoning depth for the hardest problems"
        }));
    }
    if include_ultra {
        levels.push(json!({
            "effort": "ultra",
            "description": "Maximum reasoning with automatic task delegation"
        }));
    }
    levels
}

fn provider_model_catalog_entry(
    model: &str,
    index: usize,
    context_window: u64,
    reasoning_levels: Value,
    supports_image_input: bool,
    fast_mode_enabled: bool,
) -> Value {
    let input_modalities = if supports_image_input {
        json!(["text", "image"])
    } else {
        json!(["text"])
    };
    let (additional_speed_tiers, service_tiers, default_service_tier) = if fast_mode_enabled {
        (
            json!(["fast"]),
            json!([{
                "id": "priority",
                "name": "Fast",
                "description": "Faster responses with increased usage"
            }]),
            json!("default"),
        )
    } else {
        (json!([]), json!([]), Value::Null)
    };
    json!({
        "slug": model,
        "display_name": model,
        "description": model,
        "base_instructions": CODEX_BASE_INSTRUCTIONS,
        "default_reasoning_level": default_reasoning_level(&reasoning_levels),
        "supported_reasoning_levels": reasoning_levels,
        "shell_type": "shell_command",
        "visibility": "list",
        "supported_in_api": true,
        "priority": 1000 + index,
        "supports_reasoning_summaries": true,
        "default_reasoning_summary": "none",
        "support_verbosity": false,
        "default_verbosity": null,
        "apply_patch_tool_type": null,
        "web_search_tool_type": "text",
        "truncation_policy": { "mode": "bytes", "limit": 10000 },
        "supports_parallel_tool_calls": false,
        "supports_image_detail_original": false,
        "context_window": context_window,
        "max_context_window": context_window,
        "auto_compact_token_limit": null,
        "comp_hash": null,
        "effective_context_window_percent": 95,
        "experimental_supported_tools": [],
        "input_modalities": input_modalities,
        "supports_search_tool": false,
        "use_responses_lite": false,
        "auto_review_model_override": null,
        "tool_mode": null,
        "multi_agent_version": null,
        "additional_speed_tiers": additional_speed_tiers,
        "service_tiers": service_tiers,
        "default_service_tier": default_service_tier,
        "availability_nux": null,
        "upgrade": null
    })
}

fn write_provider_model_catalog(paths: &Paths, provider: &ProviderProfile) -> Result<(), String> {
    let catalog =
        model_catalog_for_provider_with_image_route(provider, image_input_route_enabled(paths));
    write_model_catalog(paths, catalog)
}

fn write_model_catalog(paths: &Paths, catalog: Value) -> Result<(), String> {
    catalog_storage::write_catalog(&paths.codex_home.join(MODEL_CATALOG_FILENAME), catalog)
        .map_err(|error| {
            eprintln!("Model catalog update failed: {error}");
            "Could not update the model catalog. Check its contents and file permissions, then try again."
                .to_string()
        })
}

#[cfg(test)]
pub(crate) fn model_catalog_for_provider(provider: &ProviderProfile) -> Value {
    model_catalog_for_provider_with_image_route(provider, false)
}

pub(crate) fn model_catalog_for_provider_with_image_route(
    provider: &ProviderProfile,
    image_input_route_enabled: bool,
) -> Value {
    let models = codex_visible_models(provider);
    let image_input_models = routed_image_input_models(
        &models,
        &codex_image_input_models(provider),
        image_input_route_enabled,
    );
    let reasoning_efforts = codex_model_reasoning_efforts(provider);
    let context_windows = codex_model_context_windows(provider);
    let mut catalog = model_catalog_for_models(
        &models,
        ModelCatalogOptions {
            image_input_models: &image_input_models,
            reasoning_efforts: &reasoning_efforts,
            context_windows: &context_windows,
            default_context_window: provider_context_window(provider),
            reasoning_profile: reasoning_effort_profile(provider),
            fast_mode_enabled: provider.fast_mode_enabled,
        },
    );
    // Let Codex load MCP namespaces on demand instead of attaching the entire
    // desktop tool catalog to every managed Antigravity request.
    if crate::antigravity_accounts::is_id(&provider.id) {
        for entry in catalog["models"].as_array_mut().into_iter().flatten() {
            entry["supports_search_tool"] = json!(true);
            entry["base_instructions"] = json!(ANTIGRAVITY_BASE_INSTRUCTIONS);
        }
    }
    catalog
}

#[cfg(test)]
pub(crate) fn model_catalog_for_provider_group(providers: &[ProviderProfile]) -> Value {
    model_catalog_for_provider_group_with_image_route(providers, false)
}

pub(crate) fn model_catalog_for_provider_group_with_image_route(
    providers: &[ProviderProfile],
    image_input_route_enabled: bool,
) -> Value {
    let mut data = provider_group_catalog_data(providers);
    data.image_input_models = routed_image_input_models(
        &data.models,
        &data.image_input_models,
        image_input_route_enabled,
    );
    let mut catalog = model_catalog_for_models(
        &data.models,
        ModelCatalogOptions {
            image_input_models: &data.image_input_models,
            reasoning_efforts: &data.reasoning_efforts,
            context_windows: &data.context_windows,
            default_context_window: DEFAULT_MODEL_CONTEXT_WINDOW,
            reasoning_profile: ReasoningEffortProfile::Standard,
            fast_mode_enabled: data.fast_mode_enabled,
        },
    );
    let names = group_display_names::display_names(providers);
    if let Some(entries) = catalog["models"].as_array_mut() {
        for entry in entries {
            if let Some(name) = entry["slug"].as_str().and_then(|slug| names.get(slug)) {
                entry["display_name"] = json!(name);
            }
        }
    }
    catalog
}

fn write_local_proxy_config(
    paths: &Paths,
    target: LocalProxyConfigTarget<'_>,
    model: Option<&str>,
    include_model_catalog: bool,
) -> Result<(), String> {
    let _guard = crate::local_proxy::websocket_settings::config_guard()?;
    let state = try_read_state(paths)?;
    let existing = read_config_if_present(&paths.current_config)?.unwrap_or_default();
    backup_codex_config_if_needed(paths, true)?;
    let backup = read_config_if_present(&paths.config_backup)?;
    let listener = crate::local_proxy::listener_port();
    let use_openai = matches!(target, LocalProxyConfigTarget::Official)
        && listener.is_some()
        && crate::local_proxy::official_login::eligible(paths, &state);
    let token_command = std::env::current_exe()
        .map_err(|error| format!("Failed to locate Remote AI for local proxy auth: {error}"))?
        .display()
        .to_string();
    let options = LocalProxyConfig {
        route: codex_config::ProxyRoute {
            port: listener.unwrap_or(LOCAL_PROXY_PORT),
            use_openai,
            backup: backup.as_deref(),
        },
        name: match target {
            LocalProxyConfigTarget::Official => LOCAL_PROXY_PROVIDER_NAME,
            LocalProxyConfigTarget::Provider(name) => name,
        },
        model,
        model_catalog_filename: include_model_catalog.then_some(MODEL_CATALOG_FILENAME),
        requires_openai_auth: state.local_proxy_openai_auth_account_id.is_some(),
        supports_websockets: crate::local_proxy::websocket_settings::local_enabled(paths)?,
        token_command: &token_command,
    };
    let merged = codex_config::apply_local_proxy(&existing, &options)
        .map_err(|error| error.to_string())?;
    sync_local_proxy_auth_before_config_write(paths, target, &state)?;
    commit_proxy_config(paths, &existing, &merged, state.local_proxy_enabled)
}

fn read_config_if_present(path: &Path) -> Result<Option<String>, String> {
    match fs::read_to_string(path) {
        Ok(content) => Ok(Some(content)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(format!("Failed to read Codex config: {error}")),
    }
}

fn config_contains_local_proxy(config: &str) -> bool {
    codex_config::contains_local_proxy(config)
}

pub(crate) fn official_model() -> String {
    DEFAULT_OFFICIAL_MODEL.to_string()
}
