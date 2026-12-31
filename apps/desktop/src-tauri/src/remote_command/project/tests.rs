use super::*;

#[test]
fn qualified_paths_survive_different_operating_systems_and_reject_ambiguous_targets() {
    let id = Uuid::new_v4();
    for path in [r"F:\projects\测试 项目", "C:/Dev", "/work/src", "/"] {
        let uri = format!("{PREFIX}{id}/{path}");
        assert_eq!(split(&uri).unwrap(), (id, path));
    }
    for invalid in [
        "",
        "relative",
        "C:relative",
        r"\\server\share",
        "/work/../root",
        "/path\ncmd",
    ] {
        assert!(split(&format!("{PREFIX}{id}/{invalid}")).is_err());
    }
    assert!(split(&format!("{PREFIX}bad-id//work")).is_err());
}

#[test]
fn grant_cannot_retarget_after_identity_or_token_change() {
    let identity = GuiCloudIdentity {
        base_url: "https://test.invalid".into(),
        user_id: "one".into(),
    };
    let mut other = identity.clone();
    assert!(matches_identity(&identity, &other));
    other.user_id = "two".into();
    assert!(!matches_identity(&identity, &other));
    other = identity.clone();
    other.base_url = "https://another.invalid".into();
    assert!(!matches_identity(&identity, &other));
    assert_ne!(generation("before"), generation("after"));
}
