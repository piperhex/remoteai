use super::*;

#[test]
fn antigravity_rejects_stale_gpt_turns_before_default_model_substitution() {
    let target = ActiveTarget::Provider(
        serde_json::from_value(json!({
            "id":format!("antigravity_{}", "a".repeat(32)), "name":"Managed",
            "baseUrl":"https://example.invalid", "apiKey":"", "model":"gemini-test",
            "models":["gemini-test","gpt-listed"], "modelSelectionControlledByCodex":true,
            "apiFormat":"geminiGenerateContent"
        }))
        .unwrap(),
    );
    assert!(stale_provider_model(&target, || Some("gpt-unavailable")));
    for allowed in ["gemini-test", "gemini-test-high", "gpt-listed"] {
        assert!(!stale_provider_model(&target, || Some(allowed)));
    }
}

#[test]
fn antigravity_models_do_not_fall_back_to_official_chatgpt() {
    let official = ActiveTarget::Official {
        model: "gpt-test".into(),
    };
    assert!(stale_provider_model(&official, || Some(
        " gemini-4-hydrogen "
    )));
    assert!(stale_provider_model(&official, || Some(
        "claude-opus-5-5-high"
    )));
    assert!(!stale_provider_model(&official, || Some("gpt-test")));
    assert!(!stale_provider_model(&official, || None));
}

#[test]
fn third_party_catalogs_keep_their_own_selection_and_fallback_rules() {
    for (kind, controlled) in [("openai", true), ("custom", true), ("custom", false)] {
        let provider = serde_json::from_value(json!({
            "id":"test", "kind":kind, "name":"Test", "baseUrl":"https://example.invalid", "apiKey":"",
            "model":"gpt-test", "models":["gpt-test","gemini-supported","claude-supported"],
            "modelSelectionControlledByCodex":controlled, "apiFormat":"openaiResponses"
        }))
        .unwrap();
        for model in [
            "gemini-supported",
            "claude-supported",
            "gemini-other",
            "claude-other",
        ] {
            let expected = if kind == "openai" || (controlled && model.ends_with("-supported")) {
                model
            } else {
                "gpt-test"
            };
            assert_eq!(
                selected_provider_model(&json!({"model":model}), &provider),
                expected
            );
        }
        let target = ActiveTarget::Provider(Box::new(provider));
        assert!(!stale_provider_model(&target, || panic!(
            "unexpected request parsing"
        )));
    }
}
