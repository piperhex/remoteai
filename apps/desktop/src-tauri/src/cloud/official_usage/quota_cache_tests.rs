use super::*;
use serde_json::json;

fn estimate(remaining: f64, capacity: Option<f64>) -> serde_json::Value {
    json!({ "remainingUsd": remaining, "capacityUsd": capacity, "consumedUsd": 10,
        "declinePercent": 20, "startPercent": 80, "remainingPercent": 60, "startTs": 0, "endTs": 10 })
}

#[test]
fn uses_the_same_limiting_window_as_the_pc_account_quota() {
    let summary: summary::UsageSummary = serde_json::from_value(json!({
        "status": "ready", "updatedAt": 10, "accounts": [{
            "accountId": "account", "accountLabel": "Account", "tokens": 100, "costUsd": 999,
            "remainingUsd": 20, "primary": estimate(80.0, Some(100.0)),
            "secondary": estimate(20.0, Some(200.0)), "devices": []
        }]
    }))
    .unwrap();
    let values = summary.available_quotas();
    let quota = values.get("account").unwrap();
    assert_eq!(quota.remaining_usd, 20.0);
    assert_eq!(quota.capacity_usd, Some(200.0));
}

#[test]
fn concurrent_totals_require_every_selected_account_and_preserve_unknown_capacity() {
    let cache = QuotaCache {
        quotas: Some(HashMap::from([
            (
                "a".into(),
                EstimatedOfficialQuota {
                    remaining_usd: 20.0,
                    capacity_usd: Some(100.0),
                },
            ),
            (
                "b".into(),
                EstimatedOfficialQuota {
                    remaining_usd: 30.0,
                    capacity_usd: Some(200.0),
                },
            ),
            (
                "empty".into(),
                EstimatedOfficialQuota {
                    remaining_usd: 0.0,
                    capacity_usd: None,
                },
            ),
        ])),
    };
    let total = cache.selected(&["a".into(), "b".into()]).unwrap();
    assert_eq!(total.remaining_usd, 50.0);
    assert_eq!(total.capacity_usd, Some(300.0));
    assert!(cache.selected(&["a".into(), "missing".into()]).is_none());
    assert!(cache.selected(&[]).is_none());
    let empty = cache.selected(&["empty".into()]).unwrap();
    assert_eq!(empty.remaining_usd, 0.0);
    assert_eq!(empty.capacity_usd, None);
}

#[test]
fn retired_snapshots_cannot_enter_a_new_login_even_for_the_same_user() {
    let fixture = crate::cloud::credential_tests::Fixture::new();
    let old = fixture.credentials();
    let snapshot = || {
        serde_json::from_value(json!({
            "status": "ready", "updatedAt": 10, "accounts": [{
                "accountId": "account", "accountLabel": "Account", "tokens": 100, "costUsd": 5,
                "remainingUsd": 20, "devices": []
            }]
        }))
        .unwrap()
    };
    save_quotas(&old, &snapshot());
    let app = fixture.app.handle();
    let read = || {
        let epoch = credential_session::epoch(app).unwrap();
        let cache = epoch.quotas.lock().unwrap();
        cache.selected(&["account".into()])
    };
    assert_eq!(read().unwrap().remaining_usd, 20.0);
    fixture.login("second");
    assert!(read().is_none());
    fixture.login("first");
    save_quotas(&old, &snapshot());
    assert!(read().is_none());
    save_quotas(&fixture.credentials(), &snapshot());
    assert!(read().is_some());
}
