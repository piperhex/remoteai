use super::*;

#[tokio::test]
async fn webhook_checks_the_project_before_resuming_steering_or_starting_a_turn() {
    for active in [false, true] {
        let root = tempfile::tempdir().unwrap();
        let mut args = send();
        args.expected_cwd = Some("expected".into());
        let Claim::New(mut entry) = Journal::default()
            .claim(root.path(), &Mutation::Send(args.clone()))
            .await
            .unwrap()
        else {
            panic!("not new")
        };
        let mut before = thread(active);
        before["thread"]["cwd"] = json!(if active { "other" } else { "expected" });
        let mut calls = VecDeque::from([(
            "thread/read",
            json!({"threadId":"target","includeTurns":true}),
            Ok(before),
        )]);
        if !active {
            let mut changed = thread(false);
            changed["thread"]["cwd"] = json!("other");
            calls.push_back(("thread/resume", json!({"threadId":"target"}), Ok(changed)));
        }
        let fake = Fake(Mutex::new(calls));
        assert!(matches!(
            operations::send(&fake, args, &mut entry).await,
            Err(Error::ProjectMismatch)
        ));
        assert!(fake.0.lock().await.is_empty());
    }
}

#[tokio::test]
async fn only_a_definitive_inbox_project_rejection_allows_a_corrected_destination() {
    for (request, status, error, retry) in [
        ("inbox-a", "failed", "project_mismatch", true),
        ("inbox-b", "unknown", "project_mismatch", false),
        ("inbox-c", "failed", "changed", false),
        ("hook-x-d", "failed", "project_mismatch", false),
    ] {
        let home = tempfile::tempdir().unwrap();
        let journal = Journal::default();
        let mut args = send();
        args.request_id = request.into();
        args.expected_cwd = Some("project".into());
        let previous = Mutation::Send(args.clone());
        let Claim::New(mut entry) = journal.claim(home.path(), &previous).await.unwrap() else {
            panic!("not new")
        };
        entry
            .update(json!({"status":status,"error":error}))
            .await
            .unwrap();
        args.thread_id = "corrected".into();
        let corrected = Mutation::Send(args);
        let restarted = Journal::default();
        let claim = restarted.claim(home.path(), &corrected).await;
        if !retry {
            assert!(matches!(claim, Err(Error::RequestConflict)));
            continue;
        }
        assert!(matches!(claim, Ok(Claim::New(_))));
        assert!(matches!(
            restarted.claim(home.path(), &previous).await,
            Err(Error::RequestConflict)
        ));
        assert!(matches!(
            restarted.claim(home.path(), &corrected).await,
            Ok(Claim::Existing(_))
        ));
    }
}
