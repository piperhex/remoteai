use super::*;

#[test]
fn detects_an_explicitly_disabled_tool_without_overriding_the_user() {
    assert!(!tool_disabled(""));
    assert!(!tool_disabled("[features]\nview_image = false"));
    assert!(tool_disabled("[features]\nimage_generation = false"));
    assert!(tool_disabled("[features]\nimagegenext = false"));
    assert!(!tool_disabled(
        "[features]\nimagegenext = false\nimage_generation = true"
    ));
}

#[test]
fn malformed_selection_does_not_mean_use_chat() {
    for value in [
        json!({}),
        json!({"kind":"account"}),
        json!({"kind":"provider","id":"test"}),
        json!({"kind":"account","id":"key","model":"custom"}),
    ] {
        assert!(serde_json::from_value::<ImageSelection>(value).is_err());
    }
    assert_eq!(
        serde_json::to_value(ImageSelection::Chat).unwrap(),
        json!({"kind":"chat"})
    );
}
