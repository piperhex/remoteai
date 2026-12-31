use super::{
    model::Task,
    sessions::{self, Operation},
    storage::DownloadFileState,
    Reply,
};
use std::path::Path;

fn seed(state: &DownloadFileState, root: &Path) -> String {
    let task: Task = serde_json::from_value(serde_json::json!({
        "id": uuid::Uuid::new_v4().to_string(), "name": "report.bin", "size": 4,
        "received": 0, "status": "queued", "source": { "owner": "desktop-local" },
    }))
    .unwrap();
    state
        .get(root, &task.id)
        .unwrap()
        .lock()
        .unwrap()
        .put(task.clone())
        .unwrap();
    task.id
}
fn result(reply: Reply) -> serde_json::Value {
    serde_json::to_value(reply).unwrap()
}

#[test]
fn desktop_and_lan_share_all_record_kinds_and_only_one_executor() {
    let root = tempfile::tempdir().unwrap();
    let state = DownloadFileState::default();
    let id = seed(&state, root.path());
    let first = uuid::Uuid::new_v4().to_string();
    let second = uuid::Uuid::new_v4().to_string();
    for kind in ["browser", "sync"] {
        let other = seed(&state, root.path());
        let entry = state.get(root.path(), &other).unwrap();
        let mut download = entry.lock().unwrap();
        let mut task = download.record().unwrap().task.clone();
        task.extra
            .insert(kind.into(), serde_json::json!({"id": other}));
        task.status = "completed".into();
        download.put(task).unwrap();
    }
    assert_eq!(
        result(
            sessions::perform(
                &state,
                root.path(),
                &first,
                Operation::Claim { id: id.clone() }
            )
            .unwrap()
        ),
        true
    );
    assert_eq!(
        result(
            sessions::perform(
                &state,
                root.path(),
                &second,
                Operation::Claim { id: id.clone() }
            )
            .unwrap()
        ),
        false
    );
    let snapshot = result(
        sessions::perform(
            &state,
            root.path(),
            &second,
            Operation::Snapshot { active: vec![] },
        )
        .unwrap(),
    );
    assert_eq!(snapshot["tasks"].as_array().unwrap().len(), 3);
    assert_eq!(snapshot["activeIds"], serde_json::json!([id]));
    let entry = state.get(root.path(), &id).unwrap();
    assert!(sessions::check_writer(&mut entry.lock().unwrap(), Some(&second)).is_err());
    assert!(state.remove(root.path(), &id).is_err());
    assert_eq!(
        result(
            sessions::perform(
                &state,
                root.path(),
                &second,
                Operation::Pause { id: id.clone() }
            )
            .unwrap()
        ),
        false
    );
    let snapshot = result(
        sessions::perform(
            &state,
            root.path(),
            &first,
            Operation::Snapshot {
                active: vec![id.clone()],
            },
        )
        .unwrap(),
    );
    assert_eq!(snapshot["pauseIds"], serde_json::json!([id]));
    sessions::perform(
        &state,
        root.path(),
        &first,
        Operation::Release { id: id.clone() },
    )
    .unwrap();
    state.remove(root.path(), &id).unwrap();
    assert_eq!(state.list(root.path()).unwrap().len(), 2);
}

#[test]
fn reload_retains_records_without_restoring_a_stale_execution_lease() {
    let root = tempfile::tempdir().unwrap();
    let first = uuid::Uuid::new_v4().to_string();
    let second = uuid::Uuid::new_v4().to_string();
    let state = DownloadFileState::default();
    let id = seed(&state, root.path());
    sessions::perform(
        &state,
        root.path(),
        &first,
        Operation::Claim { id: id.clone() },
    )
    .unwrap();
    drop(state);
    let state = DownloadFileState::default();
    let snapshot = result(
        sessions::perform(
            &state,
            root.path(),
            &second,
            Operation::Snapshot { active: vec![] },
        )
        .unwrap(),
    );
    assert_eq!(snapshot["tasks"].as_array().unwrap().len(), 1);
    assert_eq!(snapshot["activeIds"], serde_json::json!([]));
    assert_eq!(
        result(sessions::perform(&state, root.path(), &second, Operation::Claim { id }).unwrap()),
        true
    );
}

#[test]
fn invalid_client_ids_are_rejected() {
    assert!(sessions::validate_client("../escape").is_err());
    assert!(sessions::validate_client("").is_err());
}

#[test]
fn push_shares_one_snapshot_and_limits_pause_signals_to_the_task_owner() {
    use std::{collections::HashMap, sync::Arc};
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path();
    let state = DownloadFileState::default();
    let id = seed(&state, root);
    let owner = uuid::Uuid::new_v4().to_string();
    let other = uuid::Uuid::new_v4().to_string();
    let presence = Arc::new(sessions::Presence::default());
    let views = HashMap::from([(owner.clone(), presence.clone())]);
    let perform = |client: &str, operation| {
        result(sessions::perform(&state, root, client, operation).unwrap())
    };
    assert_eq!(perform(&owner, Operation::Claim { id: id.clone() }), true);
    let mut batch = sessions::batch(&state, root, &views).unwrap();
    assert_eq!(
        serde_json::to_value(batch.for_view(&other)).unwrap()["activeIds"],
        serde_json::json!([id])
    );
    assert!(batch.expires.is_none());
    assert_eq!(
        serde_json::to_value(batch.for_view(&owner)).unwrap()["ownedIds"],
        serde_json::json!([id])
    );
    assert_eq!(
        serde_json::to_value(batch.for_view(&other)).unwrap()["ownedIds"],
        serde_json::json!([])
    );
    assert_eq!(perform(&other, Operation::Pause { id: id.clone() }), false);
    let mut batch = sessions::batch(&state, root, &views).unwrap();
    assert_eq!(
        serde_json::to_value(batch.for_view(&owner)).unwrap()["pauseIds"],
        serde_json::json!([id])
    );
    assert_eq!(
        serde_json::to_value(batch.for_view(&other)).unwrap()["pauseIds"],
        serde_json::json!([])
    );
    presence.detach();
    let offline = sessions::batch(&state, root, &HashMap::new()).unwrap();
    assert!(offline.expires.is_some());
    assert_eq!(perform(&other, Operation::Claim { id: id.clone() }), false);
    let reconnected = HashMap::from([(owner.clone(), Arc::new(sessions::Presence::default()))]);
    assert!(sessions::batch(&state, root, &reconnected)
        .unwrap()
        .expires
        .is_none());
    perform(&owner, Operation::Release { id });
    let mut released = sessions::batch(&state, root, &reconnected).unwrap();
    assert_eq!(
        serde_json::to_value(released.for_view(&other)).unwrap()["activeIds"],
        serde_json::json!([])
    );
}

#[test]
fn reads_and_nested_manifest_requests_do_not_notify_other_views() {
    use super::{push::changes, DownloadFileAction as Action};
    let id = uuid::Uuid::new_v4().to_string();
    let session = |operation| Action::Session {
        client: id.clone(),
        operation,
    };
    assert!(!changes(&Action::List));
    assert!(!changes(&session(Operation::Snapshot { active: vec![] })));
    assert!(changes(&session(Operation::Pause { id: id.clone() })));
    let owned = |request| Action::Owned {
        client: id.clone(),
        request: Box::new(request),
    };
    assert!(!changes(&owned(Action::Next { id: id.clone() })));
    assert!(changes(&owned(Action::Remove { id: id.clone() })));
}
