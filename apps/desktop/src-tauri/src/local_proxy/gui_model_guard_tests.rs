use super::*;

#[test]
fn antigravity_models_do_not_fall_back_to_unrelated_gui_routes() {
    let official = ActiveTarget::Official {
        model: "gpt-test".into(),
    };
    assert!(stale_provider_model(&official, "gemini-4-hydrogen"));
    assert!(stale_provider_model(&official, "claude-opus-5-5-high"));
    assert!(!stale_provider_model(&official, "gpt-test"));
    let provider = serde_json::from_value(json!({
        "id":"test", "name":"Test", "baseUrl":"https://example.invalid", "apiKey":"",
        "model":"gpt-test", "models":["gpt-test","gemini-supported"],
        "modelSelectionControlledByCodex":true, "apiFormat":"openaiResponses"
    }))
    .unwrap();
    let target = ActiveTarget::Provider(provider);
    assert!(stale_provider_model(&target, "gemini-4-neon"));
    assert!(!stale_provider_model(&target, "gemini-supported"));
}
