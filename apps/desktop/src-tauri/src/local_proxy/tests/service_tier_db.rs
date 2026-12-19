const SERVICE_TIER_TEST_TIMESTAMP: u64 = 100;

fn service_tier_test_entry(id: &str, service_tier: Option<&str>) -> TokenUsageEntry {
    TokenUsageEntry {
        id: id.to_string(),
        ts: SERVICE_TIER_TEST_TIMESTAMP,
        provider: "Service tier provider".to_string(),
        provider_id: Some("service-tier-provider".to_string()),
        account_id: None,
        account_email: None,
        model: "gpt-test".to_string(),
        duration_ms: Some(50),
        input_tokens: Some(80),
        output_tokens: Some(20),
        reasoning_tokens: Some(5),
        cached_tokens: Some(30),
        total_tokens: Some(100),
        service_tier: service_tier.map(str::to_string),
        model_context_window: None,
    }
}

fn assert_service_tier_entries_match(actual: &[TokenUsageEntry], expected: &[TokenUsageEntry]) {
    let mut actual = actual.to_vec();
    let mut expected = expected.to_vec();
    actual.sort_by(|left, right| left.id.cmp(&right.id));
    expected.sort_by(|left, right| left.id.cmp(&right.id));
    assert_eq!(
        serde_json::to_value(actual).unwrap(),
        serde_json::to_value(expected).unwrap()
    );
}

#[test]
fn token_usage_database_preserves_optional_service_tiers_in_both_readers() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join(TOKEN_USAGE_DB_FILE_NAME);
    let entries = [
        TokenUsageEntry {
            provider_id: None,
            ..service_tier_test_entry("unknown", None)
        },
        TokenUsageEntry {
            account_id: Some("account-1".into()),
            account_email: Some("person@example.com".into()),
            ..service_tier_test_entry("priority", Some("priority"))
        },
        service_tier_test_entry("default", Some("default")),
        service_tier_test_entry("fast", Some("fast")),
        service_tier_test_entry("ultrafast", Some("ultrafast")),
    ];
    {
        let connection = Connection::open(&path).unwrap();
        init_token_usage_schema(&connection).unwrap();
        for entry in &entries {
            insert_token_usage_entry(&connection, entry).unwrap();
        }
    }

    let connection = Connection::open(&path).unwrap();
    init_token_usage_schema(&connection).unwrap();
    let recent = list_token_usage_entries_from_db(&connection, entries.len()).unwrap();
    let since =
        list_token_usage_entries_since_from_db(&connection, SERVICE_TIER_TEST_TIMESTAMP).unwrap();
    assert_service_tier_entries_match(&recent, &entries);
    assert_service_tier_entries_match(&since, &entries);
}
