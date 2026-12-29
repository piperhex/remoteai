    #[test]
    fn new_provider_ids_are_random_version_four_uuids() {
        let paths = test_paths();
        let first = unique_provider_id(&paths);
        let second = unique_provider_id(&paths);

        assert_eq!(Uuid::parse_str(&first).unwrap().get_version_num(), 4);
        assert_eq!(Uuid::parse_str(&second).unwrap().get_version_num(), 4);
        assert_ne!(first, second);
    }

    #[test]
    fn provider_disable_rollback_preserves_a_newer_route_and_unrelated_settings() {
        let paths = test_paths();
        let original = ManagerStateFile {
            active_provider_id: Some("previous".into()),
            ..Default::default()
        };
        let mut current = ManagerStateFile {
            local_proxy_listen_on_all_interfaces: true,
            ..Default::default()
        };
        write_state(&paths, &current).unwrap();
        restore_disabled_provider(&paths, &original).unwrap();
        let restored = read_state(&paths);
        assert_eq!(restored.active_provider_id.as_deref(), Some("previous"));
        assert!(restored.local_proxy_listen_on_all_interfaces);

        current.active_provider_id = Some("new".into());
        write_state(&paths, &current).unwrap();
        assert!(clear_selected_provider(&paths, Some("previous")).is_err());
        assert_eq!(read_state(&paths).active_provider_id.as_deref(), Some("new"));
        restore_disabled_provider(&paths, &original).unwrap();
        assert_eq!(read_state(&paths).active_provider_id.as_deref(), Some("new"));
        current.active_provider_id = None;
        current.active_account_id = Some("codex".into());
        write_state(&paths, &current).unwrap();
        restore_disabled_provider(&paths, &original).unwrap();
        assert!(read_state(&paths).active_provider_id.is_none());
        fs::remove_dir_all(paths.codex_home.parent().unwrap()).unwrap();
    }

    #[test]
    fn startup_restores_the_official_config_when_the_proxy_is_off() {
        let paths = test_paths();
        let official_config = "model = \"gpt-5.5\"\n";
        write_text_atomic(&paths.config_backup, official_config).unwrap();
        write_local_proxy_config(
            &paths, LocalProxyConfigTarget::Provider("Test provider"), Some("gpt-4.1"), false,
        ).unwrap();
        write_state(
            &paths,
            &crate::models::ManagerStateFile {
                active_account_id: Some("official-account".to_string()),
                active_provider_id: Some("p".to_string()),
                ..crate::models::ManagerStateFile::default()
            },
        )
        .unwrap();

        cleanup_non_proxy_provider_state(&paths).unwrap();

        let restored = fs::read_to_string(&paths.current_config).unwrap();
        let document = restored.parse::<toml_edit::DocumentMut>().unwrap();
        assert_eq!(document["model"].as_str(), Some("gpt-5.5"));
        assert_eq!(document["model_provider"].as_str(), Some("openai"));
        assert!(!codex_config::contains_local_proxy(&restored));
        assert!(!paths.config_backup.exists());
        let state = read_state(&paths);
        assert_eq!(state.active_account_id.as_deref(), Some("official-account"));
        assert!(state.active_provider_id.is_none());
        fs::remove_dir_all(paths.codex_home.parent().unwrap()).unwrap();
    }

    #[test]
    fn invalid_config_does_not_replace_auth_or_poison_the_backup() {
        let paths = test_paths();
        let auth = test_auth();
        write_json_atomic(&paths.current_auth, &auth).unwrap();
        write_text_atomic(&paths.current_config, "[broken").unwrap();
        assert!(apply_local_proxy_config_for_paths(&paths).is_err());
        assert_eq!(read_json(&paths.current_auth).unwrap(), auth);
        assert!(!paths.config_backup.exists());
        write_text_atomic(&paths.current_config, "model='fixed'\n").unwrap();
        apply_local_proxy_config_for_paths(&paths).unwrap();
        assert_eq!(fs::read_to_string(&paths.config_backup).unwrap(), "model='fixed'\n");
        fs::remove_dir_all(paths.codex_home.parent().unwrap()).unwrap();
    }

    #[test]
    fn failed_live_history_switch_rolls_back_config_without_losing_the_backup() {
        let paths = test_paths();
        let original = "openai_base_url='https://example.test/v1'\n";
        let previous = "model_provider='codex-switch-local'\n";
        let next = "model_provider='openai'\nopenai_base_url='http://127.0.0.1:19876/codex-switch-official/v1'\n";
        write_text_atomic(&paths.config_backup, original).unwrap();
        write_text_atomic(&paths.current_config, previous).unwrap();
        fs::write(paths.codex_home.join("state_5.sqlite"), b"not a database").unwrap();
        assert!(commit_proxy_config(&paths, previous, next, true).is_err());
        assert_eq!(fs::read_to_string(&paths.current_config).unwrap(), previous);
        assert_eq!(fs::read_to_string(&paths.config_backup).unwrap(), original);
        fs::remove_dir_all(paths.codex_home.parent().unwrap()).unwrap();
    }

    #[test]
    fn empty_config_backup_is_replaced_by_the_current_config() {
        let paths = test_paths();
        write_text_atomic(&paths.config_backup, "\n").unwrap();
        let current = "model = \"gpt-5.5\"\n\n[features]\njs_repl = true\n";
        write_text_atomic(&paths.current_config, current).unwrap();

        backup_codex_config_if_needed(&paths, true).unwrap();

        assert_eq!(fs::read_to_string(&paths.config_backup).unwrap(), current);
        fs::remove_dir_all(paths.codex_home.parent().unwrap()).unwrap();
    }

    #[test]
    fn empty_config_backup_does_not_get_created_without_a_current_config() {
        let paths = test_paths();

        backup_codex_config_if_needed(&paths, true).unwrap();

        assert!(!paths.config_backup.exists());
    }

    #[test]
    fn official_proxy_without_login_selection_removes_current_auth() {
        let paths = test_paths();
        let auth = test_auth();
        let (_, _, _, id) = crate::auth::account_fields(&auth).unwrap();
        write_json_atomic(&managed_auth_path(&paths, &id), &auth).unwrap();
        write_json_atomic(&paths.current_auth, &auth).unwrap();
        write_state(
            &paths,
            &crate::models::ManagerStateFile {
                active_account_id: Some(id),
                ..crate::models::ManagerStateFile::default()
            },
        )
        .unwrap();

        apply_local_proxy_config_for_paths(&paths).unwrap();

        assert!(!paths.current_auth.exists());
        assert!(fs::read_to_string(&paths.current_config)
            .unwrap()
            .contains("requires_openai_auth = false"));
        assert_eq!(
            codex_config::root_model(&fs::read_to_string(&paths.current_config).unwrap())
                .as_deref(),
            Some(DEFAULT_OFFICIAL_MODEL)
        );
        let root = paths.codex_home.parent().unwrap();
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn official_proxy_can_start_without_any_account() {
        let paths = test_paths();

        ensure_local_proxy_compatible_for_state(&paths).unwrap();
        apply_local_proxy_config_for_paths(&paths).unwrap();

        assert!(!paths.current_auth.exists());
        assert!(fs::read_to_string(&paths.current_config)
            .unwrap()
            .contains("requires_openai_auth = false"));
        fs::remove_dir_all(paths.codex_home.parent().unwrap()).unwrap();
    }

    #[test]
    fn provider_activation_removes_stale_auth_without_openai_login_selection() {
        let paths = test_paths();
        let auth = test_auth();
        let (_, _, _, id) = crate::auth::account_fields(&auth).unwrap();
        write_json_atomic(&managed_auth_path(&paths, &id), &auth).unwrap();
        write_json_atomic(&paths.current_auth, &auth).unwrap();
        write_provider(&paths, &provider()).unwrap();
        write_state(
            &paths,
            &crate::models::ManagerStateFile {
                active_provider_id: Some("p".to_string()),
                local_proxy_openai_auth_account_id: None,
                ..crate::models::ManagerStateFile::default()
            },
        )
        .unwrap();

        // This is the path used by a hot Provider switch. It must enforce the
        // same auth-file invariant as starting the proxy from scratch.
        write_provider_local_proxy_config(&paths, &provider()).unwrap();

        assert!(!paths.current_auth.exists());
        assert_eq!(read_json(&managed_auth_path(&paths, &id)).unwrap(), auth);
        assert!(fs::read_to_string(&paths.current_config)
            .unwrap()
            .contains("requires_openai_auth = false"));
        fs::remove_dir_all(paths.codex_home.parent().unwrap()).unwrap();
    }

    #[test]
    fn official_proxy_config_restores_selected_login_auth_after_provider_switch() {
        let paths = test_paths();
        let auth = test_auth();
        let (_, _, _, id) = crate::auth::account_fields(&auth).unwrap();
        write_json_atomic(&managed_auth_path(&paths, &id), &auth).unwrap();
        write_state(
            &paths,
            &crate::models::ManagerStateFile {
                local_proxy_openai_auth_account_id: Some(id),
                ..crate::models::ManagerStateFile::default()
            },
        )
        .unwrap();

        write_official_local_proxy_config(&paths).unwrap();

        assert!(paths.current_auth.exists());
        assert!(fs::read_to_string(&paths.current_config)
            .unwrap()
            .contains("requires_openai_auth = true"));
        fs::remove_dir_all(paths.codex_home.parent().unwrap()).unwrap();
    }

    #[test]
    fn restoring_official_config_preserves_current_non_provider_settings() {
        let paths = test_paths();
        let options = LocalProxyConfig {
            route: codex_config::ProxyRoute { port: LOCAL_PROXY_PORT, use_openai: false, backup: None },
            name: "Proxy",
            model: Some("deepseek-chat"),
            model_catalog_filename: Some(MODEL_CATALOG_FILENAME),
            requires_openai_auth: false,
            supports_websockets: false,
            token_command: "csw",
        };
        let current = codex_config::apply_local_proxy(STALE_OFFICIAL_CONFIG, &options)
            .unwrap()
            .replace("js_repl = true", "js_repl = false")
            .replace(
                "BROWSER_USE_AVAILABLE_BACKENDS = \"iab\"",
                "BROWSER_USE_AVAILABLE_BACKENDS = \"chrome,iab\"",
            )
            .replace("old-hash", "trusted-client-hash")
            .replace(
                "NODE_REPL_TRUSTED_CODE_PATHS = 'C:\\old'",
                "NODE_REPL_TRUSTED_CODE_PATHS = 'C:\\Users\\Test\\.codex;C:\\Users\\Test\\AppData\\Local\\OpenAI\\Codex'",
            )
            .replace("sandbox = \"workspace-write\"", "sandbox = \"elevated\"");
        write_text_atomic(&paths.config_backup, STALE_OFFICIAL_CONFIG).unwrap();
        write_text_atomic(&paths.current_config, &current).unwrap();

        restore_official_config(&paths).unwrap();

        let restored = fs::read_to_string(&paths.current_config).unwrap();
        assert!(restored.contains("model = \"gpt-5.5\""));
        assert!(restored.contains("js_repl = false"));
        assert!(restored.contains("BROWSER_USE_AVAILABLE_BACKENDS = \"chrome,iab\""));
        assert!(restored.contains("NODE_REPL_TRUSTED_CODE_PATHS = 'C:\\Users\\Test\\.codex"));
        assert!(restored.contains("sandbox = \"elevated\""));
        assert!(restored.contains("https://custom.example.com/v1"));
        assert!(!restored.contains(codex_config::LOCAL_PROXY_BASE_URL));
        restored.parse::<toml_edit::DocumentMut>().unwrap();
        assert!(!paths.config_backup.exists());
        fs::remove_dir_all(paths.codex_home.parent().unwrap()).unwrap();
    }

    #[test]
    fn official_proxy_keeps_agent_identity_out_of_current_auth() {
        let paths = test_paths();
        let auth = test_agent_identity_auth();
        let (_, _, _, id) = crate::auth::account_fields(&auth).unwrap();
        write_json_atomic(&managed_auth_path(&paths, &id), &auth).unwrap();
        write_state(
            &paths,
            &crate::models::ManagerStateFile {
                active_account_id: Some(id),
                ..crate::models::ManagerStateFile::default()
            },
        )
        .unwrap();

        ensure_local_proxy_compatible_for_state(&paths).unwrap();
        apply_local_proxy_config_for_paths(&paths).unwrap();
        assert!(!paths.current_auth.exists());
        fs::remove_dir_all(paths.codex_home.parent().unwrap()).unwrap();
    }

    #[test]
    fn proxy_start_allows_an_agent_identity_when_a_provider_is_selected() {
        let paths = test_paths();
        let auth = test_agent_identity_auth();
        let (_, _, _, id) = crate::auth::account_fields(&auth).unwrap();
        write_json_atomic(&managed_auth_path(&paths, &id), &auth).unwrap();
        write_provider(&paths, &provider()).unwrap();
        write_state(
            &paths,
            &crate::models::ManagerStateFile {
                active_account_id: Some(id),
                active_provider_id: Some("p".to_string()),
                ..crate::models::ManagerStateFile::default()
            },
        )
        .unwrap();

        ensure_local_proxy_compatible_for_state(&paths).unwrap();
        apply_local_proxy_config_for_paths(&paths).unwrap();
        assert!(!paths.current_auth.exists());
        fs::remove_dir_all(paths.codex_home.parent().unwrap()).unwrap();
    }

    #[test]
    fn selected_proxy_openai_login_writes_auth_and_enables_config_flag() {
        let paths = test_paths();
        let auth = test_auth();
        let (_, _, _, id) = crate::auth::account_fields(&auth).unwrap();
        write_json_atomic(&managed_auth_path(&paths, &id), &auth).unwrap();
        write_provider(&paths, &provider()).unwrap();
        write_state(
            &paths,
            &crate::models::ManagerStateFile {
                active_provider_id: Some("p".to_string()),
                local_proxy_openai_auth_account_id: Some(id),
                ..crate::models::ManagerStateFile::default()
            },
        )
        .unwrap();

        ensure_local_proxy_compatible_for_state(&paths).unwrap();
        apply_local_proxy_config_for_paths(&paths).unwrap();

        assert_eq!(read_json(&paths.current_auth).unwrap(), auth);
        assert!(fs::read_to_string(&paths.current_config)
            .unwrap()
            .contains("requires_openai_auth = true"));

        let mut state = read_state(&paths);
        state.local_proxy_openai_auth_account_id = None;
        write_state(&paths, &state).unwrap();
        apply_local_proxy_config_for_paths(&paths).unwrap();

        assert!(!paths.current_auth.exists());
        assert!(fs::read_to_string(&paths.current_config)
            .unwrap()
            .contains("requires_openai_auth = false"));
        fs::remove_dir_all(paths.codex_home.parent().unwrap()).unwrap();
    }

    #[test]
    fn agent_identity_cannot_be_used_as_proxy_openai_login() {
        let paths = test_paths();
        let auth = test_agent_identity_auth();
        let (_, _, _, id) = crate::auth::account_fields(&auth).unwrap();
        write_json_atomic(&managed_auth_path(&paths, &id), &auth).unwrap();

        let error = validate_local_proxy_openai_auth_account(&paths, Some(&id)).unwrap_err();

        assert!(error.contains("OAuth token"));
        fs::remove_dir_all(paths.codex_home.parent().unwrap()).unwrap();
    }

    #[test]
    fn local_proxy_config_points_codex_to_local_responses() {
        let options = LocalProxyConfig {
            route: codex_config::ProxyRoute { port: LOCAL_PROXY_PORT, use_openai: false, backup: None },
            name: "Proxy",
            model: Some("deepseek-chat"),
            model_catalog_filename: Some(MODEL_CATALOG_FILENAME),
            requires_openai_auth: false,
            supports_websockets: false,
            token_command: r"C:\Program Files\Remote AI\csw.exe",
        };
        let merged = codex_config::apply_local_proxy("model = \"old\"", &options).unwrap();
        assert!(merged.contains("model_provider = \"codex-switch-local\""));
        assert!(merged.contains("model = \"deepseek-chat\""));
        assert!(merged.contains("model_catalog_json = \"codex-switch-model-catalog.json\""));
        assert!(merged.contains("base_url = \"http://127.0.0.1:15722/v1\""));
        assert!(merged.contains("requires_openai_auth = false"));
        let document = merged.parse::<toml_edit::DocumentMut>().unwrap();
        let provider = &document["model_providers"][codex_config::LOCAL_PROXY_PROVIDER_ID];
        assert_eq!(
            provider["http_headers"][LOCAL_PROXY_ACTOR_AUTHORIZATION_HEADER].as_str(),
            Some(LOCAL_PROXY_TOKEN)
        );
        assert!(merged.contains("--print-local-proxy-token"));
        assert_eq!(
            provider["auth"]["command"].as_str(),
            Some(r"C:\Program Files\Remote AI\csw.exe")
        );
        assert!(!merged.contains("model = \"old\""));
    }

    #[test]
    fn switching_provider_replaces_the_previous_proxy_model() {
        let first = LocalProxyConfig {
            route: codex_config::ProxyRoute { port: LOCAL_PROXY_PORT, use_openai: false, backup: None },
            name: "First",
            model: Some("first-model"),
            model_catalog_filename: Some(MODEL_CATALOG_FILENAME),
            requires_openai_auth: false,
            supports_websockets: false,
            token_command: "csw",
        };
        let second = LocalProxyConfig {
            route: codex_config::ProxyRoute { port: LOCAL_PROXY_PORT, use_openai: false, backup: None },
            name: "Second",
            model: Some("second-model"),
            model_catalog_filename: Some(MODEL_CATALOG_FILENAME),
            requires_openai_auth: false,
            supports_websockets: false,
            token_command: "csw",
        };

        let first_config = codex_config::apply_local_proxy("", &first).unwrap();
        let second_config = codex_config::apply_local_proxy(&first_config, &second).unwrap();

        assert_eq!(
            codex_config::root_model(&second_config).as_deref(),
            Some("second-model")
        );
        assert!(!second_config.contains("first-model"));
    }

    #[test]
    fn switch_control_uses_fixed_model_name_for_codex() {
        let provider = provider();

        assert_eq!(
            codex_model_for_provider(&provider),
            CODEX_SWITCH_CONTROL_MODEL
        );
    }

    #[test]
    fn codex_control_uses_first_available_provider_model() {
        let mut provider = provider();
        provider.model_selection_controlled_by_codex = true;
        provider.model = "stale-model".to_string();
        provider.models = vec!["available-model".to_string(), "second-model".to_string()];

        assert_eq!(codex_model_for_provider(&provider), "available-model");
    }

    #[test]
    fn synced_openai_provider_allows_empty_api_key() {
        let mut provider = provider();
        provider.kind = ProviderKind::OpenAi;
        provider.api_key = "  ".to_string();

        let profile = normalize_synced_provider(provider).unwrap();

        assert!(profile.api_key.is_empty());
    }

    #[test]
    fn synced_antigravity_preset_allows_empty_api_key() {
        let mut provider = provider();
        provider.name = "Google Antigravity".to_string();
        provider.base_url = "http://localhost:51122/v1".to_string();
        provider.api_key.clear();

        let profile = normalize_synced_provider(provider).unwrap();

        assert!(profile.api_key.is_empty());
    }

    #[test]
    fn local_preset_save_policy_allows_empty_keys_only_for_exact_identities() {
        use crate::preset_provider::allows_missing_api_key_fields;

        assert!(allows_missing_api_key_fields(
            ProviderKind::Custom,
            "Ollama",
            "http://localhost:11434/v1",
            ProviderApiFormat::OpenaiResponses,
        ));
        assert!(allows_missing_api_key_fields(
            ProviderKind::Custom,
            "LM Studio",
            "http://127.0.0.1:1234/v1",
            ProviderApiFormat::OpenaiResponses,
        ));
        assert!(!allows_missing_api_key_fields(
            ProviderKind::Custom,
            "Ollama",
            "http://192.168.1.2:11434/v1",
            ProviderApiFormat::OpenaiResponses,
        ));
        assert!(!allows_missing_api_key_fields(
            ProviderKind::Custom,
            "OpenRouter",
            "https://openrouter.ai/api/v1",
            ProviderApiFormat::OpenaiResponses,
        ));
    }
