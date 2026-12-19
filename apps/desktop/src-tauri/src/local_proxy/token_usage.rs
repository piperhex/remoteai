/// Loads persisted usage without model-catalog enrichment for frequent summary refreshes.
pub(crate) fn load_token_usage_summary_entries<R: Runtime>(
    app: &tauri::AppHandle<R>,
    start_ts: u64,
) -> Result<Vec<TokenUsageEntry>, String> {
    let connection = open_token_usage_db(app)?;
    list_token_usage_entries_since_from_db(&connection, start_ts)
}

fn append_token_usage_entry<R: Runtime>(
    app: &tauri::AppHandle<R>,
    entry: &TokenUsageEntry,
) -> Result<(), String> {
    let connection = open_token_usage_db(app)?;
    insert_token_usage_entry(&connection, entry)
}

fn official_model_context_windows(paths: &Paths) -> HashMap<String, u64> {
    read_json(&paths.codex_home.join("models_cache.json"))
        .ok()
        .map(|catalog| model_context_windows_from_catalog(&catalog))
        .unwrap_or_default()
}

fn update_cached_official_model_context_windows<R: Runtime>(
    app: &tauri::AppHandle<R>,
    paths: &Paths,
    settings: &AppSettings,
) -> Result<(), String> {
    update_cached_model_context_windows(paths, settings, |catalog| {
        official_context_models::complete(app, catalog, &settings.official_model_context_windows)
    })
}

fn update_cached_model_context_windows(
    paths: &Paths,
    settings: &AppSettings,
    complete: impl FnOnce(&mut Value) -> bool,
) -> Result<(), String> {
    if !should_update_official_model_cache(paths) {
        return Ok(());
    }
    let path = paths.codex_home.join("models_cache.json");
    if !path.exists() {
        return Ok(());
    }
    let mut catalog = read_json(&path)?;
    let completed = complete(&mut catalog);
    let updated = apply_official_context_windows(
        &mut catalog,
        settings.gpt_5_6_sol_context_window,
        &settings.official_model_context_windows,
    );
    if completed || updated {
        write_json_if_changed(&path, &catalog)?;
    }
    Ok(())
}

fn should_update_official_model_cache(paths: &Paths) -> bool {
    let state = read_state(paths);
    if state.active_provider_group.is_some() {
        return false;
    }
    let Some(provider_id) = state.active_provider_id.as_deref() else {
        return true;
    };
    providers::read_provider(paths, provider_id)
        .map(|provider| providers::uses_upstream_official_models(&provider))
        .unwrap_or(false)
}

fn upstream_official_provider_names(paths: &Paths) -> HashSet<String> {
    providers::list_provider_profiles(paths)
        .unwrap_or_default()
        .into_iter()
        .filter(providers::uses_upstream_official_models)
        .map(|provider| provider.name)
        .collect()
}

struct ProviderContextWindowLookup {
    default: u64,
    models: HashMap<String, u64>,
}

impl ProviderContextWindowLookup {
    fn for_model(&self, model: &str) -> u64 {
        self.models.get(model).copied().unwrap_or(self.default)
    }
}

fn provider_context_windows(paths: &Paths) -> HashMap<String, ProviderContextWindowLookup> {
    providers::list_provider_profiles(paths)
        .unwrap_or_default()
        .into_iter()
        .map(|provider| {
            let mut models = provider
                .models
                .iter()
                .map(|model| {
                    (
                        model.clone(),
                        providers::effective_provider_context_window_for_model(&provider, model),
                    )
                })
                .collect::<HashMap<_, _>>();
            models.insert(
                providers::CODEX_SWITCH_CONTROL_MODEL.to_string(),
                providers::effective_provider_context_window_for_model(&provider, &provider.model),
            );
            let windows = ProviderContextWindowLookup {
                default: providers::effective_provider_context_window(&provider),
                models,
            };
            (provider.name.clone(), windows)
        })
        .collect()
}

fn uses_official_model_context(
    provider: &str,
    upstream_official_provider_names: &HashSet<String>,
) -> bool {
    provider == "Official Codex" || upstream_official_provider_names.contains(provider)
}

fn model_context_windows_from_catalog(catalog: &Value) -> HashMap<String, u64> {
    catalog
        .get("models")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|model| {
            let slug = model.get("slug").and_then(Value::as_str)?;
            let context_window = model
                .get("context_window")
                .and_then(Value::as_u64)
                .or_else(|| model.get("max_context_window").and_then(Value::as_u64))?;
            let effective_percent = model
                .get("effective_context_window_percent")
                .and_then(Value::as_u64)
                .unwrap_or(DEFAULT_EFFECTIVE_CONTEXT_WINDOW_PERCENT);
            Some((
                slug.to_string(),
                context_window.saturating_mul(effective_percent) / 100,
            ))
        })
        .collect()
}

fn open_token_usage_db<R: Runtime>(
    app: &tauri::AppHandle<R>,
) -> Result<LockedTokenUsageConnection, String> {
    let guard = token_usage_db_lock()
        .lock()
        .map_err(|error| format!("Failed to lock token usage database: {error}"))?;
    let path = token_usage_db_path(app)?;
    let parent = path
        .parent()
        .ok_or_else(|| "Token usage database path has no parent directory".to_string())?;
    fs::create_dir_all(parent)
        .map_err(|error| format!("Failed to create {}: {error}", parent.display()))?;

    let connection = Connection::open(&path)
        .map_err(|error| format!("Failed to open {}: {error}", path.display()))?;
    connection
        .busy_timeout(Duration::from_secs(3))
        .map_err(|error| format!("Failed to configure {}: {error}", path.display()))?;
    init_token_usage_schema(&connection)?;
    seed_provider_token_usage_totals(&connection)?;
    Ok(LockedTokenUsageConnection {
        _guard: guard,
        connection,
    })
}

fn init_token_usage_schema(connection: &Connection) -> Result<(), String> {
    connection
        .execute_batch(
            r#"
            PRAGMA journal_mode = WAL;
            CREATE TABLE IF NOT EXISTS token_usage_entries (
                id TEXT PRIMARY KEY,
                ts INTEGER NOT NULL,
                provider TEXT NOT NULL,
                provider_id TEXT,
                account_id TEXT,
                account_email TEXT,
                model TEXT NOT NULL,
                duration_ms INTEGER,
                input_tokens INTEGER,
                output_tokens INTEGER,
                reasoning_tokens INTEGER,
                cached_tokens INTEGER,
                total_tokens INTEGER,
                created_at_ms INTEGER NOT NULL,
                service_tier TEXT
            );
            CREATE INDEX IF NOT EXISTS token_usage_entries_ts_id
                ON token_usage_entries (ts DESC, id DESC);
            CREATE TABLE IF NOT EXISTS provider_token_usage_totals (
                identity TEXT PRIMARY KEY,
                provider TEXT NOT NULL,
                provider_id TEXT,
                total_tokens INTEGER NOT NULL
            );
            "#,
        )
        .map_err(|error| format!("Failed to initialize token usage database: {error}"))
}

fn insert_token_usage_entry(
    connection: &Connection,
    entry: &TokenUsageEntry,
) -> Result<(), String> {
    let inserted = connection
        .execute(
            r#"
            INSERT OR IGNORE INTO token_usage_entries (
                id, ts, provider, provider_id, account_id, account_email, model, duration_ms,
                input_tokens, output_tokens, reasoning_tokens, cached_tokens,
                total_tokens, created_at_ms, service_tier
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)
            "#,
            token_usage_params(entry),
        )
        .map_err(|error| format!("Failed to insert token usage entry: {error}"))?;
    if inserted > 0 {
        add_provider_token_usage_total(connection, entry)?;
    }
    Ok(())
}
