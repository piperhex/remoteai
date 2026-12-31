use super::*;
use serde_json::json;
use std::sync::atomic::{AtomicUsize, Ordering};
use tokio::sync::oneshot;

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

#[derive(Default)]
struct DelayedReads {
    registry: Registry,
    active: AtomicUsize,
    peak: AtomicUsize,
    delivered: Mutex<Vec<Value>>,
}

struct DelayedWatch {
    entered: oneshot::Receiver<()>,
    release: oneshot::Sender<()>,
    disconnect: CancellationToken,
    task: tokio::task::JoinHandle<()>,
}

impl DelayedReads {
    async fn read(
        self: Arc<Self>,
        generation: usize,
        started: oneshot::Sender<()>,
        wait: oneshot::Receiver<()>,
    ) -> Result<Value, String> {
        tokio::task::spawn_blocking(move || {
            let count = self.active.fetch_add(1, Ordering::SeqCst) + 1;
            self.peak.fetch_max(count, Ordering::SeqCst);
            started.send(()).unwrap();
            wait.blocking_recv().unwrap();
            self.active.fetch_sub(1, Ordering::SeqCst);
            Ok(json!(generation))
        })
        .await
        .unwrap()
    }

    async fn start(self: &Arc<Self>, generation: usize) -> DelayedWatch {
        let key = (Some("tab".into()), "reused".into());
        let (stop, id) = self.registry.start(key.clone()).await.unwrap();
        let (pending, queued) = oneshot::channel();
        let (started, entered) = oneshot::channel();
        let (release, wait) = oneshot::channel();
        let disconnect = CancellationToken::new();
        let closed = disconnect.clone();
        let view = self.clone();
        let read = self.clone().read(generation, started, wait);
        let task = tokio::spawn(async move {
            run_until_cancelled(stop, closed.cancelled(), async {
                pending.send(()).unwrap();
                let data = view.registry.sample(read).await.unwrap();
                view.delivered.lock().await.push(data);
            })
            .await;
            view.registry.finish(&key, id).await;
        });
        queued.await.unwrap();
        DelayedWatch {
            entered,
            release,
            disconnect,
            task,
        }
    }
}

#[tokio::test]
async fn cancelled_samples_hold_slots_until_blocking_work_finishes_and_never_publish() {
    tokio::time::timeout(Duration::from_secs(15), verify_delayed_reads())
        .await
        .expect("cancelled watches or completed reads did not release their resources");
}

async fn verify_delayed_reads() {
    let reads = Arc::new(DelayedReads::default());
    let mut blocked = Vec::new();
    let mut current = reads.start(0).await;
    for generation in 1..=MAX_ACTIVE_READS {
        current.entered.await.unwrap();
        blocked.push(current.release);
        if generation % 2 == 0 {
            current.disconnect.cancel();
            current.task.await.unwrap();
            current = reads.start(generation).await;
        } else {
            let next = reads.start(generation).await;
            current.task.await.unwrap();
            current = next;
        }
    }
    // The old observers have stopped. Their reads are still running and the next one must wait.
    assert_eq!(reads.active.load(Ordering::SeqCst), MAX_ACTIVE_READS);
    assert_eq!(reads.registry.reads.available_permits(), 0);
    assert!(matches!(
        current.entered.try_recv(),
        Err(oneshot::error::TryRecvError::Empty)
    ));
    let latest = reads.start(MAX_ACTIVE_READS + 1).await;
    current.task.await.unwrap();
    assert!(
        current.release.send(()).is_err(),
        "queued read should be cancelled"
    );

    blocked.pop().unwrap().send(()).unwrap();
    latest.entered.await.unwrap();
    assert_eq!(reads.active.load(Ordering::SeqCst), MAX_ACTIVE_READS);
    latest.release.send(()).unwrap();
    latest.task.await.unwrap();
    for release in blocked {
        release.send(()).unwrap();
    }
    let _all = reads
        .registry
        .reads
        .acquire_many(MAX_ACTIVE_READS as u32)
        .await
        .unwrap();
    assert_eq!(reads.peak.load(Ordering::SeqCst), MAX_ACTIVE_READS);
    assert_eq!(reads.active.load(Ordering::SeqCst), 0);
    assert_eq!(
        *reads.delivered.lock().await,
        vec![json!(MAX_ACTIVE_READS + 1)]
    );
}
