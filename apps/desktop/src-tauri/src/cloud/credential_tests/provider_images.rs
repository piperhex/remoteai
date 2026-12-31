use super::*;

const INITIAL: &str = "2026-01-01T00:00:00Z";
const NEXT: &str = "2026-02-01T00:00:00Z";
const LATER: &str = "2026-03-01T00:00:00Z";

fn provider() -> ProviderSyncPayload {
    serde_json::from_value(json!({
        "id":"picture-test","kind":"custom","name":"Test","baseUrl":"https://first.example.test/v1",
        "model":"gpt-5","models":["gpt-5"],"apiKey":"fixture","apiFormat":"openaiResponses",
        "lastModifiedAt":INITIAL,
    }))
    .unwrap()
}

#[test]
fn image_upload_merges_explicit_choices_but_never_authorizes_another_address() {
    let fixture = Fixture::new();
    let app = fixture.app.handle();
    let mut legacy = provider();
    let current = || collect_local_provider(app, &legacy.id).unwrap();
    assert!(apply_remote_provider(app, &legacy).unwrap());
    let initial = serde_json::to_value(current()).unwrap();
    assert!(initial.get("imageUploadEnabled").is_none());
    assert!(initial["fieldModifiedAt"]
        .get("imageUploadEnabled")
        .is_none());

    let mut first = provider();
    first.image_upload_enabled = Some(true);
    assert!(apply_remote_provider(app, &first).unwrap());
    legacy.name = "Renamed".into();
    legacy.field_modified_at.name = NEXT.into();
    assert!(apply_remote_provider(app, &legacy).unwrap());
    assert_eq!(current().image_upload_enabled, Some(true));
    first.image_upload_enabled = Some(false);
    first.field_modified_at.image_upload_enabled = NEXT.into();
    assert!(apply_remote_provider(app, &first).unwrap());
    assert_eq!(current().image_upload_enabled, Some(false));
    first.image_upload_enabled = Some(true);
    first.field_modified_at.image_upload_enabled = INITIAL.into();
    assert!(!apply_remote_provider(app, &first).unwrap());
    first.field_modified_at.image_upload_enabled = LATER.into();
    assert!(apply_remote_provider(app, &first).unwrap());

    legacy.base_url = "https://second.example.test/v1".into();
    legacy.field_modified_at.base_url = LATER.into();
    assert!(apply_remote_provider(app, &legacy).unwrap());
    assert_eq!(current().image_upload_enabled, Some(false));
    first.field_modified_at.image_upload_enabled = "2030-01-01T00:00:00Z".into();
    assert!(!apply_remote_provider(app, &first).unwrap());
    assert_eq!(current().base_url, legacy.base_url);
    assert_eq!(current().image_upload_enabled, Some(false));
}

#[test]
fn image_upload_single_and_batch_sync_work_with_legacy_and_upgraded_servers() {
    for batch in [false, true] {
        let fixture = Fixture::new();
        let app = fixture.app.handle().clone();
        let mut row = provider();
        row.image_upload_enabled = Some(true);
        assert!(apply_remote_provider(&app, &row).unwrap());
        let row = collect_local_provider(&app, &row.id).unwrap();
        let worker = thread::spawn(move || {
            let (mut settings, mut credentials) = cloud_snapshot(&app).unwrap();
            let client = client();
            for _ in 0..2 {
                if batch {
                    let context = SyncUpload {
                        app: &app,
                        client: &client,
                        settings: &mut settings,
                        credentials: &mut credentials,
                    };
                    let records = SyncRecords::Providers(std::slice::from_ref(&row));
                    assert_eq!(upload_sync_records(context, records).unwrap(), 1);
                } else {
                    upsert_remote_provider_payload(
                        &app,
                        &client,
                        &mut settings,
                        &mut credentials,
                        &row,
                    )
                    .unwrap();
                }
            }
        });
        for upgraded in [false, true] {
            if batch {
                let mut migrated = serde_json::to_value(provider()).unwrap();
                migrated["imageUploadEnabled"] = Value::Null;
                migrated["lastModifiedAt"] = json!(LATER);
                let snapshot = if upgraded {
                    json!({"providers":[migrated]})
                } else {
                    json!({"providers":[]})
                };
                respond(fixture.recv("/sync/providers"), 200, snapshot);
            }
            check_upload(&fixture, batch, true, upgraded);
            if !upgraded {
                check_upload(&fixture, batch, false, true);
            }
        }
        worker.join().unwrap();
        assert_eq!(
            collect_local_provider(fixture.app.handle(), "picture-test")
                .unwrap()
                .image_upload_enabled,
            Some(true)
        );
    }
}

fn check_upload(fixture: &Fixture, batch: bool, enabled: bool, accept: bool) {
    let path = if batch {
        "/sync/providers"
    } else {
        "/sync/providers/picture-test"
    };
    let mut request = fixture.recv(path);
    assert_eq!(request.method().as_str(), "PUT");
    let body: Value = serde_json::from_reader(request.as_reader()).unwrap();
    let row = if batch { &body["providers"][0] } else { &body };
    assert_eq!(row["name"], "Test");
    assert_eq!(
        row.get("imageUploadEnabled"),
        enabled.then_some(&Value::Bool(true))
    );
    assert_eq!(
        row["fieldModifiedAt"].get("imageUploadEnabled").is_some(),
        enabled
    );
    if accept {
        respond(request, 200, json!({"count":1}));
    } else {
        respond(
            request,
            400,
            json!({"message":["property imageUploadEnabled should not exist"]}),
        );
    }
}
