#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{ProviderApiFormat, ProviderKind};
    use serde_json::json;

    #[test]
    fn archive_keeps_payload_encrypted_inside_plain_zip() {
        let payload =
            AccountArchivePayload {
                format_version: 2,
                aggregates: vec![crate::aggregate_sync::AggregateSyncEntry {
                id: "route-one".into(), modified_at: Utc::now(),
                config: Some(serde_json::from_value(json!({
                    "id":"route-one", "name":"Route", "model":"public", "enabled":true,
                    "memberProviderIds":["provider-1","provider-2"],
                    "memberModels":{"provider-1":"alias-a", "provider-2":"alias-b"},
                    "failoverPolicy":{"routingStrategy":"priority","recoverySuccessThreshold":3,
                        "errorRateThresholdPercent":40,"errorRateMinRequests":20}
                })).unwrap()),
            }],
                exported_at: "2026-07-04T00:00:00Z".to_string(),
                active_account_id: Some("account-1".to_string()),
                active_provider_id: Some("provider-1".to_string()),
                accounts: vec![AccountArchiveEntry {
                    id: "account-1".to_string(),
                    auth: json!({
                        "tokens": {
                            "access_token": "plain-secret-access-token",
                        }
                    }),
                    group: "work".to_string(),
                    note: "plain-secret-note".to_string(),
                    expires_at: "2026-12-31".to_string(),
                    private_details: AccountPrivateDetails {
                        alias: None,
                        password: "plain-secret-password".to_string(),
                        phone_number: "+65 6123 4567".to_string(),
                        totp_secret: "JBSWY3DPEHPK3PXP".to_string(),
                    },
                    usage: UsageSummary::default(),
                    auto_switch_priority: 0,
                    auto_switch_threshold: 0.0,
                    last_modified_at: Some("2026-07-04T00:00:00Z".to_string()),
                }],
                providers: vec![ProviderSyncPayload {
                    request_options: Some(
                        serde_json::from_value(json!({
                            "useFullUrl": true, "headers": { "X-Region": "private-region" },
                            "body": { "temperature": 0.4 }
                        }))
                        .unwrap(),
                    ),
                    id: "provider-1".to_string(),
                    kind: ProviderKind::Custom,
                    name: "Gateway".to_string(),
                    group: String::new(),
                    base_url: "https://gateway.example.com/v1".to_string(),
                    api_key: "plain-secret-provider-key".to_string(),
                    model: "gpt-4.1".to_string(),
                    models: vec!["gpt-4.1".to_string()],
                    model_reasoning_efforts: Default::default(),
                    model_context_windows: Default::default(),
                    model_api_formats: Default::default(),
                    image_input_models: vec!["gpt-4.1".to_string()],
                    context_window: None,
                    model_selection_controlled_by_codex: false,
                    fast_mode_enabled: false,
                    image_upload_enabled: Some(true),
                    api_format: ProviderApiFormat::OpenaiResponses,
                    balance_script: None,
                    market_source: None,
                    balance_platform: None,
                    balance_query_url: None,
                    balance_query_token: None,
                    wallet_query_url: None,
                    wallet_query_token: None,
                    wallet_username: None,
                    wallet_password: None,
                    last_modified_at: "2026-07-04T00:00:00Z".to_string(),
                    field_modified_at: Default::default(),
                }],
            };

        let archive = encode_archive(&payload).expect("archive should encode");
        let directory = tempfile::tempdir().unwrap();
        let archive_path = directory.path().join("roundtrip.cs");
        fs::write(&archive_path, &archive).unwrap();
        let roundtrip =
            decode_archive(&archive_path).expect("bounded archive decoder should round trip");
        assert_eq!(
            serde_json::to_value(&roundtrip).unwrap(),
            serde_json::to_value(&payload).unwrap()
        );
        let archive_text = String::from_utf8_lossy(&archive);
        assert!(archive_text.contains(ARCHIVE_PAYLOAD_FILE));
        assert!(!archive_text.contains("plain-secret-access-token"));
        assert!(!archive_text.contains("plain-secret-provider-key"));
        assert!(!archive_text.contains("plain-secret-note"));
        assert!(!archive_text.contains("plain-secret-password"));
        assert!(!archive_text.contains("private-region"));

        let mut zip = ZipArchive::new(Cursor::new(archive)).expect("archive should be a plain zip");
        let mut encrypted = Vec::new();
        zip.by_name(ARCHIVE_PAYLOAD_FILE)
            .expect("zip should contain encrypted payload file")
            .read_to_end(&mut encrypted)
            .expect("payload should read");
        assert!(encrypted.starts_with(ARCHIVE_MAGIC));
        assert!(!String::from_utf8_lossy(&encrypted).contains("plain-secret-note"));
        assert!(!String::from_utf8_lossy(&encrypted).contains("plain-secret-provider-key"));
        assert!(!String::from_utf8_lossy(&encrypted).contains("plain-secret-password"));

        let compressed = decrypt_payload(&encrypted).expect("payload should decrypt");
        let json = gunzip(&compressed).expect("payload should decompress");
        let restored: AccountArchivePayload =
            serde_json::from_slice(&json).expect("payload should decode");
        assert_eq!(restored.accounts[0].note, "plain-secret-note");
        assert_eq!(
            restored.accounts[0].private_details.password,
            "plain-secret-password"
        );
        assert_eq!(restored.providers[0].api_key, "plain-secret-provider-key");
        assert_eq!(restored.aggregates[0].config, payload.aggregates[0].config);
        assert_eq!(
            restored.providers[0].request_options,
            payload.providers[0].request_options
        );
        let profile = provider_payload_to_profile(&restored.providers[0]).unwrap();
        assert_eq!(profile.image_upload_enabled, Some(true));
        let exported = provider_payload_from_profile(
            profile,
            restored.providers[0].last_modified_at.clone(),
            restored.providers[0].field_modified_at.clone(),
        );
        assert_eq!(exported.image_upload_enabled, Some(true));
        assert_eq!(
            exported.request_options,
            payload.providers[0].request_options
        );
    }
    #[test]
    fn bounded_archive_reader_rejects_inflated_payloads_without_reading_the_rest() {
        let compressed = gzip(&vec![0; 4096]).unwrap();
        assert_eq!(
            read_bounded_archive(GzDecoder::new(compressed.as_slice()), 128).unwrap_err(),
            "file_transfer_too_large"
        );
        assert_eq!(
            read_bounded_archive(Cursor::new(b"1234"), 4).unwrap(),
            b"1234"
        );
        assert_eq!(
            read_bounded_archive(Cursor::new(b"12345"), 4).unwrap_err(),
            "file_transfer_too_large"
        );
    }
}
