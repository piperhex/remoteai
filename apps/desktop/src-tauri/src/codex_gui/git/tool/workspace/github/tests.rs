use super::*;

#[test]
fn pr_target_rejects_retargeted_project_branch_or_revision_before_dispatch() {
    let mut summary = Summary {
        number: 42,
        title: "title".into(),
        url: "https://github.com/team/repo/pull/42".into(),
        state: "OPEN".into(),
        is_draft: false,
        head_ref_oid: "a".repeat(40),
        base_ref_name: "main".into(),
        base_ref_oid: "b".repeat(40),
        head_ref_name: "topic".into(),
        author: None,
    };
    let target = Target {
        number: 42,
        oid: summary.head_ref_oid.clone(),
        url: summary.url.clone(),
        base: summary.base_ref_name.clone(),
        base_oid: summary.base_ref_oid.clone(),
    };
    assert_eq!(summary.check(&target, true).unwrap().slug, "team/repo");
    summary.base_ref_name = "release".into();
    assert!(summary.check(&target, true).is_err());
    summary.base_ref_name = "main".into();
    summary.url = "https://github.com/other/repo/pull/42".into();
    assert!(summary.check(&target, true).is_err());
    summary.url.clone_from(&target.url);
    summary.number = 43;
    assert!(summary.check(&target, true).is_err());
    summary.number = 42;
    summary.base_ref_oid = "c".repeat(40);
    assert!(summary.check(&target, true).is_err());
    summary.base_ref_oid.clone_from(&target.base_oid);
    summary.head_ref_oid = "d".repeat(40);
    assert!(summary.check(&target, true).is_err());
}

#[test]
fn pr_targets_never_infer_endpoints_from_authentication_data_or_extra_path_components() {
    use target::Repository;
    for bad in [
        "http://host/a/b",
        "https://user:pass@host/a/b",
        "https://host/a/b/issues",
        "https://host/a/b?query=secret",
        "https://host/a/b#foo",
        "https://host/a/%2e%2e",
    ] {
        assert!(Repository::from_web(bad).is_err(), "{bad}");
    }
    let remote = Repository::from_remote("https://user:token@host/team/private.git").unwrap();
    assert_eq!(remote.web_url(), "https://host/team/private");
    assert_eq!(
        remote.path("pulls/12/reviews"),
        "repos/team/private/pulls/12/reviews"
    );
}

#[test]
fn checkout_and_creation_recheck_same_sha_branch_switches_and_hidden_changes() {
    use crate::codex_gui::git::tool::tests::Repo;
    let local = Repo::new(true);
    let head = changes::head(&local.0).unwrap();
    check_local(&local.0, &head, Some("main")).unwrap();
    local.git(&["switch", "-c", "other"]);
    assert!(matches!(
        check_local(&local.0, &head, Some("main")),
        Err(GitError::Workspace(_))
    ));
    local.git(&["update-index", "--assume-unchanged", "one.txt"]);
    local.write("one.txt", "hidden\n");
    assert!(matches!(
        check_local(&local.0, &head, Some("other")),
        Err(GitError::ReviewHiddenFiles)
    ));
}

#[test]
fn github_details_strip_internal_metadata_and_keep_checks_and_inline_discussion() {
    let data = json!({"number":4,"state":"OPEN","isDraft":false,"url":"https://example.invalid/pr/4",
        "body":"description","author":{"login":"alex","email":"internal"},"title":"work",
        "headRefOid":"a".repeat(40),"baseRefName":"main","baseRefOid":"b".repeat(40),"headRefName":"work",
        "files":[{"path":"one.txt","additions":1,"deletions":0}],
        "statusCheckRollup":[{"context":"test","state":"SUCCESS"},{"name":"lint","status":"IN_PROGRESS","conclusion":""}],
        "comments":[{"author":{"login":"j"},"body":"Looks good"}],
        "reviews":[{"author":{"login":"x"},"state":"APPROVED","body":"Ready"}]});
    let value = details(
        data,
        json!([{"user":{"login":"j"},"body":"Line","line":2,"side":"RIGHT","path":"one.txt"}]),
    )
    .unwrap();
    assert_eq!(value.checks[0].name, "test");
    assert_eq!(value.checks[1].status, "IN_PROGRESS");
    assert_eq!(value.notes.len(), 3);
    assert_eq!(value.notes[2].line, Some(2));
    assert!(!serde_json::to_string(&value).unwrap().contains("internal"));
}
