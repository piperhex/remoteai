use super::*;

fn error() -> Value {
    json!({"eventId":"one", "message":json!({
        "error":{"code":"upstream_disconnected","message":"client.proxyWebSocket.interrupted",
            "type":"invalid_request_error"}, "status":400, "type":"error"
    }).to_string()})
}

fn failure(id: &str) -> Value {
    json!({"id":id, "status":"failed", "error":error()})
}

#[test]
fn only_an_intact_interruption_envelope_can_request_a_continuation() {
    let original = error();
    assert!(interruption(&original));
    let wrapped = format!(
        "unexpected status 400 {}, url: http://localhost",
        original["message"].as_str().unwrap()
    );
    assert!(interruption(
        &json!({"message":"failed","additionalDetails":wrapped})
    ));
    for plain in [
        "client.proxyWebSocket.interrupted",
        "Reconnecting... 2/5",
        "upstream_disconnected",
    ] {
        assert!(!interruption(&json!({"message":plain})));
    }
    for (path, value) in [
        ("/status", json!(500)),
        ("/type", json!("response.failed")),
        ("/error/code", json!("bad_request")),
        ("/error/message", json!("client.proxyWebSocket.timeout")),
    ] {
        let mut altered: Value =
            serde_json::from_str(original["message"].as_str().unwrap()).unwrap();
        *altered.pointer_mut(path).unwrap() = value;
        assert!(!interruption(&json!({"message":altered.to_string()})));
    }
}

#[tokio::test]
async fn only_live_failed_turns_schedule_once_and_the_sixth_failure_is_terminal() {
    let retries = Retries::default();
    assert!(retries
        .finished("a", &mut failure("history"))
        .await
        .is_none());
    for (index, seconds) in [1, 3, 5, 7, 10].into_iter().enumerate() {
        let id = index.to_string();
        retries.started("a", &id).await.unwrap();
        assert!(retries.finished("a", &mut failure("old")).await.is_none());
        let mut turn = failure(&id);
        let (ticket, delay) = retries.finished("a", &mut turn).await.unwrap();
        assert_eq!(turn["connectionRetry"]["attempt"], index + 1);
        assert_eq!(delay, Duration::from_secs(seconds));
        let mut duplicate = failure(&id);
        assert!(retries.finished("a", &mut duplicate).await.is_none());
        assert_eq!(duplicate["connectionRetry"], turn["connectionRetry"]);
        assert!(retries.started("a", &id).await.is_none());
        let (first, second) = tokio::join!(retries.claim(&ticket), retries.claim(&ticket));
        assert_ne!(first, second);
    }
    retries.started("a", "sixth").await.unwrap();
    let mut last = failure("sixth");
    assert!(retries.finished("a", &mut last).await.is_none());
    assert!(last.get("connectionRetry").is_none());
    assert!(!retries.pending().await);
    retries.started("a", "new").await.unwrap();
    let (_, delay) = retries.finished("a", &mut failure("new")).await.unwrap();
    assert_eq!(delay, Duration::from_secs(1));
}

#[tokio::test]
async fn an_earlier_proxy_retry_counts_but_other_threads_and_user_sends_are_independent() {
    let retries = Retries::default();
    let (budget, _) = retries.started("a", "first").await.unwrap();
    budget.reserve().unwrap();
    let (ticket, delay) = retries.finished("a", &mut failure("first")).await.unwrap();
    assert_eq!(delay, Duration::from_secs(3));
    retries.started("b", "other").await.unwrap();
    let (other, delay) = retries.finished("b", &mut failure("other")).await.unwrap();
    assert_eq!(delay, Duration::from_secs(1));
    retries.started("a", "user").await.unwrap();
    assert!(!retries.claim(&ticket).await);
    assert!(retries.claim(&other).await);
    retries.started("b", "success").await.unwrap();
    let mut success = failure("success");
    success["status"] = "completed".into();
    assert!(retries.finished("b", &mut success).await.is_none());
    assert!(!retries.pending().await);
}

#[tokio::test]
async fn interrupted_stops_unrelated_errors_and_missing_identifiers_do_not_resume() {
    let retries = Retries::default();
    for mut turn in [
        json!({"id":"one","status":"interrupted","error":error()}),
        json!({"id":"one","status":"failed","error":{"message":"HTTP 401"}}),
        json!({"id":"one","status":"failed","error":{"message":error()["message"]}}),
    ] {
        retries.started("a", "one").await.unwrap();
        assert!(retries.finished("a", &mut turn).await.is_none());
        assert!(!retries.pending().await);
    }
}

#[test]
fn only_an_idle_unarchived_root_conversation_is_eligible() {
    let snapshot =
        json!({"thread":{"id":"a","status":{"type":"systemError"},"source":"appServer"}});
    assert!(eligible_thread("a", &snapshot));
    assert!(!eligible_thread("b", &snapshot));
    for (field, value) in [
        ("source", json!({"subAgent":{"thread_spawn":{}}})),
        ("parentThreadId", json!("parent")),
        ("status", json!({"type":"active"})),
        ("archived", json!(true)),
    ] {
        let mut other = snapshot.clone();
        other["thread"][field] = value;
        assert!(!eligible_thread("a", &other));
    }
}
