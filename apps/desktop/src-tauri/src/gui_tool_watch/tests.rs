use super::*;
use serde_json::json;

#[test]
fn core_operations_reject_nested_writes_and_unbounded_parameters() {
    for input in [
        json!({"operation":"guiGitSettings","autoMessage":true}),
        json!({"operation":"toolDetails","threadId":"x","turnId":"t","itemId":"../other"}),
        json!({"operation":"toolDetails","threadId":"x","turnId":"t","itemId":"i","request":{}}),
        json!({"operation":"guiGitWorkspace","request":{"operation":"switch","cwd":"project","branch":"main"}}),
        json!({"operation":"guiGitWorkflowV1","tool":"checks","cwd":"project","request":{"action":"run"}}),
        json!({"operation":"guiTaskReview","cwd":"project","action":"createPullRequest"}),
        json!({"operation":"guiGitHistory","cwd":"project","skip":1}),
        json!({"operation":"runningAgents","threadIds":vec!["thread";257]}),
        json!({"operation":"guiGitChanges","cwd":"x".repeat(4097)}),
        json!({"operation":"guiGitChanges","cwd":"ok","request":{"operation":"write"}}),
        json!({"operation":"guiAndroidDisplayV1","request":{"action":"input"}}),
        json!({"operation":"guiAndroidDisplayV1","request":{"action":"state","remoteOwner":"other"}}),
        json!({"operation":"guiTerminalWrite","id":"a","data":"text"}),
        json!({"operation":"remoteDesktopPrivacy","id":"session","ticket":"one","enabled":true}),
        json!({"operation":"remoteDesktopPrivacy","id":"session","ticket":""}),
        json!({"operation":"agentProjectForward","deviceId":"any","input":{"operation":"usageSummary"}}),
    ] {
        assert!(Source::parse(input.clone(), false).is_err(), "{input}");
        assert!(Source::parse(input, true).is_err());
    }
    assert!(!valid_id("../other"));
    assert!(!valid_id(&"z".repeat(81)));
}

#[test]
fn git_job_subscriptions_accept_only_read_only_handles() {
    let job = Uuid::new_v4().to_string();
    let input = json!({"operation":"guiGitWorkflowV1","tool":"sync","cwd":"",
        "request":{"action":"projectStatus","job":job}});
    for hosted in [true, false] {
        assert!(Source::parse(input.clone(), hosted).is_ok());
        let mut cwd = input.clone();
        cwd["cwd"] = json!("/project");
        assert!(Source::parse(cwd, hosted).is_ok());
        for request in [
            json!({"action":"cancelProject","job":job}),
            json!({"action":"startProject","task":{"kind":"githubDevice"}}),
            json!({"action":"snapshot"}),
            json!({"action":"projectStatus","job":"bad"}),
            json!({"action":"projectStatus","job":job,"task":{}}),
        ] {
            let mut rejected = input.clone();
            rejected["request"] = request;
            assert!(Source::parse(rejected, hosted).is_err());
        }
        let mut checks = input.clone();
        checks["tool"] = json!("checks");
        checks["cwd"] = json!("/project");
        assert!(Source::parse(checks, hosted).is_err());
    }
}

#[test]
fn hosted_and_native_readers_share_the_safe_gui_subset() {
    for input in [
        json!({"operation":"guiGitSettings"}),
        json!({"operation":"toolDetails","threadId":"x","turnId":"t","itemId":"i"}),
        json!({"operation":"guiGitChanges","cwd":"project"}),
        json!({"operation":"guiGitRepository","cwd":"project"}),
        json!({"operation":"guiGitHistory","cwd":"project","skip":0}),
        json!({"operation":"guiGitWorkspace","request":{"operation":"status","cwd":"project"}}),
        json!({"operation":"guiGitWorkflowV1","tool":"checks","cwd":"project","request":{"action":"snapshot"}}),
        json!({"operation":"guiTaskReview","cwd":"project","action":"snapshot"}),
        json!({"operation":"runningAgents","threadIds":["a"]}),
        json!({"operation":"usageSummary","threadId":"a"}),
        json!({"operation":"conversationMetrics","threadId":"a"}),
        json!({"operation":"guiCliStatus"}),
        json!({"operation":"guiTerminalRead","id":"a","cursor":0}),
        json!({"operation":"guiAndroidDisplayV1","request":{"action":"state"}}),
    ] {
        assert!(Source::parse(input.clone(), false).is_ok(), "{input}");
        assert!(Source::parse(input, true).is_ok());
    }
    for input in [
        json!({"operation":"guiLocalSshMonitor","id":"local"}),
        json!({"operation":"remoteDesktopStatus","id":"session","expiresAt":123}),
        json!({"operation":"chromePluginStatus","homeId":"home"}),
    ] {
        assert!(Source::parse(input.clone(), false).is_ok());
        assert!(Source::parse(input, true).is_err());
    }
}

#[test]
fn privacy_progress_requires_a_supported_local_desktop() {
    let input = json!({"operation":"remoteDesktopPrivacy","id":"session","ticket":"one"});
    assert_eq!(
        Source::parse(input.clone(), false).is_ok(),
        cfg!(any(windows, target_os = "macos"))
    );
    assert!(Source::parse(input.clone(), true).is_err());
    for field in ["id", "ticket"] {
        for invalid in [String::new(), "x".repeat(257)] {
            let mut request = input.clone();
            request[field] = json!(invalid);
            assert!(Source::parse(request, false).is_err());
        }
    }
}

#[tokio::test]
async fn replacement_and_cleanup_cannot_cancel_a_new_watch_or_another_tab() {
    let registry = Registry::default();
    let first = (Some("first".into()), "watch".into());
    let other = (Some("second".into()), "watch".into());
    let (old, old_id) = registry.start(first.clone()).await.unwrap();
    let (another, _) = registry.start(other).await.unwrap();
    let (replacement, current_id) = registry.start(first.clone()).await.unwrap();
    assert!(old.is_cancelled());
    registry.finish(&first, old_id).await;
    assert!(!replacement.is_cancelled());
    registry.finish(&first, current_id).await;
    assert!(replacement.is_cancelled());
    assert!(!another.is_cancelled());
}

#[tokio::test]
async fn one_tab_cannot_consume_other_tabs_limits() {
    let registry = Registry::default();
    for i in 0..MAX_PER_VIEW {
        registry.start((None, format!("watch-{i}"))).await.unwrap();
    }
    assert!(registry.start((None, "extra".into())).await.is_err());
    assert!(registry
        .start((Some("tab".into()), "extra".into()))
        .await
        .is_ok());
}
