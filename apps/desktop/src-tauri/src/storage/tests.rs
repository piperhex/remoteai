#[cfg(test)]
mod tests {
    use std::fs;

    use super::{
        apply_app_settings_version_migration, change_concurrent_account_routing, read_state,
        should_activate_import, should_sync_current_as_active, try_read_state, update_state,
        write_managed_auth_if_unchanged, write_state, write_text_if_changed,
    };
    use crate::models::{AppSettings, ManagerStateFile, DEFAULT_CLOUD_BASE_URL};
    use crate::storage::{managed_auth_path, read_json, write_json_atomic, Paths};
    use serde_json::json;

    fn test_paths() -> Paths {
        let root = std::env::temp_dir().join(format!(
            "codex-switch-storage-test-{}",
            uuid::Uuid::new_v4()
        ));
        Paths {
            current_auth: root.join("codex-home/auth.json"),
            current_config: root.join("codex-home/config.toml"),
            codex_home: root.join("codex-home"),
            accounts: root.join("app-data/accounts"),
            providers: root.join("app-data/providers"),
            config_backup: root.join("app-data/config-before-provider.toml"),
            state_file: root.join("app-data/state.json"),
        }
    }

    #[test]
    fn text_is_only_replaced_when_contents_change() {
        let root = std::env::temp_dir().join(format!(
            "codex-switch-storage-test-{}",
            uuid::Uuid::new_v4()
        ));
        let path = root.join("config.toml");

        assert!(write_text_if_changed(&path, "model = \"first\"\n").unwrap());
        assert!(!write_text_if_changed(&path, "model = \"first\"\n").unwrap());
        assert_eq!(fs::read_to_string(&path).unwrap(), "model = \"first\"\n");

        assert!(write_text_if_changed(&path, "model = \"second\"\n").unwrap());
        assert_eq!(fs::read_to_string(&path).unwrap(), "model = \"second\"\n");

        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn stale_state_write_preserves_the_latest_concurrent_routing_setting() {
        let paths = test_paths();
        write_state(&paths, &ManagerStateFile::default()).unwrap();
        let mut stale = read_state(&paths);

        update_state(&paths, |state| {
            state.concurrent_account_group = Some("work".to_string());
            change_concurrent_account_routing(state, true, "test update");
            Ok(())
        })
        .unwrap();
        stale.local_proxy_enabled = true;
        write_state(&paths, &stale).unwrap();

        let saved = try_read_state(&paths).unwrap();
        assert!(saved.concurrent_account_routing_enabled);
        assert_eq!(saved.concurrent_account_group.as_deref(), Some("work"));
        assert!(saved.local_proxy_enabled);
        fs::remove_dir_all(paths.codex_home.parent().unwrap()).unwrap();
    }

    #[test]
    fn auto_reset_settings_survive_stale_writes_and_can_be_disabled() {
        let paths = test_paths();
        write_state(&paths, &ManagerStateFile::default()).unwrap();
        let stale = read_state(&paths);
        update_state(&paths, |state| {
            state.auto_reset.enabled = true;
            state.auto_reset.max_cards = 3;
            state.auto_reset.reserve_cards = 1;
            state.auto_reset.account_ids = Some(vec!["selected".into()]);
            state.auto_reset_settings_changed = true;
            Ok(())
        }).unwrap();
        write_state(&paths, &stale).unwrap();
        let saved = try_read_state(&paths).unwrap().auto_reset;
        assert!(saved.enabled);
        assert_eq!(saved.max_cards, 3);
        assert_eq!(saved.reserve_cards, 1);
        assert_eq!(saved.account_ids, Some(vec!["selected".into()]));
        update_state(&paths, |state| {
            state.auto_reset.enabled = false;
            state.auto_reset_settings_changed = true;
            Ok(())
        }).unwrap();
        assert!(!try_read_state(&paths).unwrap().auto_reset.enabled);
        fs::remove_dir_all(paths.codex_home.parent().unwrap()).unwrap();
    }

    #[test]
    fn lan_key_changes_survive_stale_writes_without_restoring_revoked_keys() {
        let paths = test_paths();
        let initial = ManagerStateFile {
            local_proxy_lan_api_key: Some("legacy-secret".into()),
            ..Default::default()
        };
        write_state(&paths, &initial).unwrap();
        update_state(&paths, |state| {
            state.local_proxy_lan_api_key = None;
            state.local_proxy_lan_api_keys = vec![crate::models::LocalProxyLanApiKey {
                id: "first".into(), name: "First".into(), api_key: "new-secret".into(),
                enabled: true, quota_usd: Some(5.0),
                usage_review_threshold: crate::models::DEFAULT_LAN_USAGE_REVIEW_THRESHOLD,
            }];
            state.local_proxy_lan_api_keys_changed = true;
            Ok(())
        }).unwrap();
        write_state(&paths, &initial).unwrap();
        let migrated = try_read_state(&paths).unwrap();
        assert!(migrated.local_proxy_lan_api_key.is_none());
        assert_eq!(migrated.local_proxy_lan_api_keys.len(), 1);
        assert!(!migrated.local_proxy_lan_api_keys_changed);

        update_state(&paths, |state| {
            state.local_proxy_lan_api_keys.clear();
            state.local_proxy_lan_api_keys_changed = true;
            Ok(())
        }).unwrap();
        write_state(&paths, &migrated).unwrap();
        let revoked = try_read_state(&paths).unwrap();
        assert!(revoked.local_proxy_lan_api_key.is_none());
        assert!(revoked.local_proxy_lan_api_keys.is_empty());
        let serialized = read_json(&paths.state_file).unwrap();
        assert!(serialized.get("localProxyLanApiKeysChanged").is_none());
        fs::remove_dir_all(paths.codex_home.parent().unwrap()).unwrap();
    }

    #[test]
    fn invalid_state_cannot_be_replaced_with_default_values() {
        let paths = test_paths();
        let mut initial = ManagerStateFile::default();
        change_concurrent_account_routing(&mut initial, true, "test setup");
        write_state(&paths, &initial).unwrap();
        fs::write(&paths.state_file, b"{invalid").unwrap();

        assert!(try_read_state(&paths).is_err());
        assert!(read_state(&paths).concurrent_account_routing_enabled);
        assert!(write_state(&paths, &ManagerStateFile::default()).is_err());
        assert_eq!(fs::read(&paths.state_file).unwrap(), b"{invalid");
        fs::remove_dir_all(paths.codex_home.parent().unwrap()).unwrap();
    }

    #[test]
    fn stale_request_cannot_overwrite_a_new_login_credential() {
        let paths = test_paths();
        let id = "account-1";
        let stale = json!({ "tokens": { "access_token": "stale" } });
        let refreshed_stale = json!({ "tokens": { "access_token": "refreshed-stale" } });
        let fresh_login = json!({ "tokens": { "access_token": "fresh-login" } });
        write_json_atomic(&managed_auth_path(&paths, id), &fresh_login).unwrap();

        assert!(!write_managed_auth_if_unchanged(&paths, id, &stale, &refreshed_stale).unwrap());
        assert_eq!(read_json(&managed_auth_path(&paths, id)).unwrap(), fresh_login);

        fs::remove_dir_all(paths.codex_home.parent().unwrap()).unwrap();
    }

    #[test]
    fn upgrades_default_only_unset_cloud_servers_and_preserve_custom_timeouts() {
        let custom = "https://cloud.example.com";
        for (saved, expected) in [(None, DEFAULT_CLOUD_BASE_URL), (Some(custom), custom)] {
            let mut settings: AppSettings = serde_json::from_value(json!({
                "cloudBaseUrl": saved,
                "lastStartedVersion": "2.0.0",
                "upstream429RetryTimeoutSeconds": 300,
                "sseIdleTimeoutMigrated": true,
            })).unwrap();

            assert!(apply_app_settings_version_migration(&mut settings, "2.1.0"));
            assert_eq!(settings.cloud_base_url.as_deref(), Some(expected));
            assert_eq!(settings.last_started_version.as_deref(), Some("2.1.0"));
            assert_eq!(settings.upstream_429_retry_timeout_seconds, 300);

            settings.cloud_base_url = None;
            assert!(!apply_app_settings_version_migration(&mut settings, "2.1.0"));
            assert!(settings.cloud_base_url.is_none());
        }
    }

    #[test]
    fn sse_timeout_migration_updates_only_the_old_default_and_only_once() {
        for (seconds, expected) in [(120, 240), (600, 600), (240, 240)] {
            let mut settings: AppSettings = serde_json::from_value(json!({
                "sseIdleTimeout": { "enabled": false, "timeoutSeconds": seconds },
                "lastStartedVersion": "2.0.0",
            })).unwrap();
            assert!(apply_app_settings_version_migration(&mut settings, "2.0.0"));
            assert_eq!(settings.sse_idle_timeout.timeout_seconds, expected);
            assert!(!settings.sse_idle_timeout.enabled);
            settings.sse_idle_timeout.timeout_seconds = 120;
            let serialized = serde_json::to_value(settings).unwrap();
            let mut reloaded: AppSettings = serde_json::from_value(serialized).unwrap();
            assert!(!apply_app_settings_version_migration(&mut reloaded, "2.0.0"));
            assert_eq!(reloaded.sse_idle_timeout.timeout_seconds, 120);
        }
    }

    #[test]
    fn first_official_import_becomes_active_when_codex_has_no_auth() {
        assert!(should_activate_import(
            &ManagerStateFile::default(),
            false,
            false
        ));
    }

    #[test]
    fn passive_import_does_not_replace_existing_codex_auth() {
        assert!(!should_activate_import(
            &ManagerStateFile::default(),
            false,
            true
        ));
    }

    #[test]
    fn passive_import_does_not_take_over_an_active_provider() {
        let state = ManagerStateFile {
            active_provider_id: Some("provider-1".to_string()),
            ..ManagerStateFile::default()
        };

        assert!(!should_activate_import(&state, false, false));
    }

    #[test]
    fn explicit_activation_still_replaces_existing_codex_auth() {
        assert!(should_activate_import(
            &ManagerStateFile::default(),
            true,
            true
        ));
    }

    #[test]
    fn proxy_login_auth_does_not_replace_the_active_upstream_account_on_startup() {
        let state = ManagerStateFile {
            active_account_id: Some("upstream-account".to_string()),
            local_proxy_enabled: true,
            local_proxy_openai_auth_account_id: Some("login-account".to_string()),
            ..ManagerStateFile::default()
        };

        assert!(!should_sync_current_as_active(
            &state,
            "login-account",
            false,
            false
        ));
    }
}
