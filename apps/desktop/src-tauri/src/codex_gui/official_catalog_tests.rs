use super::*;
use tauri::async_runtime::block_on;

fn query(refresh_id: Uuid, source: Source) -> Query {
    Query {
        refresh_id,
        account_id: "account-a".into(),
        source,
    }
}

fn response() -> Result<GuiResponse> {
    Ok(GuiResponse {
        data: json!({"data": []}),
    })
}

#[test]
fn a_backup_can_publish_once_and_only_before_the_official_response() {
    let refreshes = Refreshes::default();
    let id = Uuid::new_v4();
    let official = query(id, Source::Official);
    let backup = query(id, Source::Admin);
    let (primary, start) = block_on(refreshes.begin(&official)).unwrap().unwrap();
    let (secondary, backup_start) = block_on(refreshes.begin(&backup)).unwrap().unwrap();
    assert_eq!(start, backup_start);
    assert!(block_on(refreshes.begin(&backup)).is_err());
    refreshes.publish(&backup, response).unwrap();
    assert!(primary.has_changed().is_ok());
    refreshes.publish(&official, response).unwrap();
    assert!(secondary.has_changed().is_err());
    assert!(refreshes
        .publish(&backup, || panic!("late Admin cache write"))
        .is_err());
    assert!(block_on(refreshes.begin(&backup)).is_err());
}

#[test]
fn replacing_a_refresh_cancels_both_sources_and_ignores_a_late_cancel() {
    let refreshes = Refreshes::default();
    let id = Uuid::new_v4();
    let official = query(id, Source::Official);
    let backup = query(id, Source::Admin);
    let (primary, _) = block_on(refreshes.begin(&official)).unwrap().unwrap();
    let (secondary, _) = block_on(refreshes.begin(&backup)).unwrap().unwrap();
    let latest = query(Uuid::new_v4(), Source::Official);
    let (current, _) = block_on(refreshes.begin(&latest)).unwrap().unwrap();
    assert!(primary.has_changed().is_err());
    assert!(secondary.has_changed().is_err());
    block_on(refreshes.begin(&query(id, Source::Cancel))).unwrap();
    assert!(current.has_changed().is_ok());
    assert!(refreshes
        .publish(&official, || panic!("stale write"))
        .is_err());
    refreshes.cancel_all();
    assert!(current.has_changed().is_err());
    assert!(refreshes
        .publish(&latest, || panic!("wrong account"))
        .is_err());
}

#[test]
fn a_timeout_or_an_account_change_cannot_restart_admin() {
    let refreshes = Refreshes::default();
    let id = Uuid::new_v4();
    let (current, _) = block_on(refreshes.begin(&query(id, Source::Official)))
        .unwrap()
        .unwrap();
    let mut backup = query(id, Source::Admin);
    backup.account_id = "account-b".into();
    assert!(block_on(refreshes.begin(&backup)).is_err());
    block_on(refreshes.begin(&query(id, Source::Cancel))).unwrap();
    assert!(current.has_changed().is_err());
    assert!(block_on(refreshes.begin(&query(id, Source::Admin))).is_err());
}

#[test]
fn no_backup_or_cache_write_after_expiration_or_for_an_unrelated_provider() {
    let refreshes = Refreshes::default();
    let id = Uuid::new_v4();
    let official = query(id, Source::Official);
    let backup = query(id, Source::Admin);
    let (primary, _) = block_on(refreshes.begin(&official)).unwrap().unwrap();
    refreshes.0.blocking_lock().as_mut().unwrap().started -= GUI_REFRESH_TIMEOUT;
    assert!(refreshes
        .publish(&official, || panic!("expired cache update"))
        .is_err());
    assert!(block_on(refreshes.begin(&backup)).is_err());
    assert!(primary.has_changed().is_err());
    let provider = query(id, Source::Provider);
    let (active, _) = block_on(refreshes.begin(&provider)).unwrap().unwrap();
    assert!(block_on(refreshes.begin(&backup)).is_err());
    assert!(active.has_changed().is_ok());
    refreshes.publish(&provider, response).unwrap();
    assert!(active.has_changed().is_err());
}

#[test]
fn an_early_failure_allows_one_backup_then_releases_the_refresh() {
    let refreshes = Refreshes::default();
    let id = Uuid::new_v4();
    let official = query(id, Source::Official);
    let backup = query(id, Source::Admin);
    drop(block_on(refreshes.begin(&official)).unwrap());
    block_on(refreshes.finish(id, false));
    drop(block_on(refreshes.begin(&backup)).unwrap());
    block_on(refreshes.finish(id, false));
    assert!(refreshes.0.blocking_lock().is_none());
}

#[test]
fn requests_are_typed_and_cannot_fall_through_to_model_list() {
    for source in ["official", "admin", "cancel", "provider"] {
        let request = serde_json::from_value::<super::super::GuiRequest>(json!({
            "operation":"models", "discovery":{"accountId":"a","refreshId":Uuid::new_v4(),"source":source}
        })).unwrap();
        assert!(matches!(request.into_rpc(), Err(GuiError::InvalidRequest)));
    }
    assert!(serde_json::from_value::<super::super::GuiRequest>(json!({
        "operation":"models", "discovery":{"accountId":"a","refreshId":"invalid","source":"admin"}
    }))
    .is_err());
}
