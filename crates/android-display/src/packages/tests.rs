use super::*;
use crate::{App, Request};

fn app(name: &str, removable: bool) -> Arc<App> {
    Arc::new(App {
        name: name.into(),
        package: name.into(),
        version: "1".into(),
        audio: false,
        supports_computer_input: false,
        removable,
        icon: String::new(),
    })
}

#[test]
fn package_manager_only_removes_launchable_third_party_apps_in_the_same_profile() {
    let names = third_party("package:org.test\r\npackage:remote.ai\nerror:pkg\npackage:bad;cmd");
    assert_eq!(
        names,
        HashSet::from(["org.test".into(), "remote.ai".into()])
    );
    let mut catalog = Catalog {
        sdk: 35,
        user: Some(0),
        apps: vec![app("org.test", true), app("system", false)],
    };
    assert_eq!(check_app(&catalog, 0, "org.test"), Ok(()));
    assert_eq!(check_app(&catalog, 0, "system"), Err(Error::SystemApp));
    assert_eq!(check_app(&catalog, 1, "org.test"), Err(Error::Unavailable));
    for id in ["org.test;id", "org", "remote.ai", "-k", "org.test\n"] {
        assert_eq!(check_app(&catalog, 0, id), Err(Error::Unavailable));
    }
    catalog.user = None;
    assert_eq!(check_app(&catalog, 0, "org.test"), Err(Error::Unavailable));
}

#[test]
fn management_protocol_never_accepts_a_host_path_or_retargets_an_upload() {
    for request in [
        r#"{"action":"beginInstall","serial":"a","user":0,"size":8,"path":"x.apk"}"#,
        r#"{"action":"finishInstall","upload":"5637b5c5-61cd-4050-a28d-269dbe512271","serial":"b"}"#,
        r#"{"action":"uninstall","serial":"a","user":0,"package":"org.test","flags":["-k"]}"#,
    ] {
        assert!(serde_json::from_str::<Request>(request).is_err());
    }
    let catalog = Catalog {
        sdk: 35,
        user: Some(0),
        apps: vec![app("org.test", true)],
    };
    let page = serde_json::to_value(catalog.page(0)).unwrap();
    assert_eq!(page["packageUser"], 0);
    assert_eq!(page["apps"][0]["removable"], true);
    assert!(serde_json::from_str::<Request>(
        r#"{"action":"apps","serial":"a","offset":0,"refresh":false}"#
    )
    .is_ok());
}

#[test]
fn transfers_require_exact_order_allow_identical_retries_and_delete_the_consumed_file() {
    let uploads = Uploads::default();
    let id = uploads.begin("phone".into(), 7, 8).unwrap();
    let prefix = STANDARD.encode(ZIP_HEADER);
    let suffix = STANDARD.encode(b"data");
    assert_eq!(uploads.write(id, 4, suffix.clone()), Err(Error::Transfer));
    assert_eq!(uploads.write(id, 0, prefix.clone()), Ok(()));
    assert_eq!(uploads.write(id, 0, prefix), Ok(()));
    assert_eq!(uploads.write(id, 4, suffix.clone()), Ok(()));
    assert_eq!(uploads.write(id, 4, suffix.clone()), Ok(()));
    assert_eq!(
        uploads.write(id, 4, STANDARD.encode(b"more")),
        Err(Error::Transfer)
    );
    assert_eq!(uploads.write(id, 8, suffix), Err(Error::Transfer));
    let upload = uploads.take(id).unwrap();
    assert_eq!((&*upload.serial, upload.user), ("phone", 7));
    let path = upload.file.path().to_owned();
    assert_eq!(std::fs::read(&path).unwrap(), b"PK\x03\x04data");
    assert!(matches!(uploads.take(id), Err(Error::Transfer)));
    drop(upload);
    assert!(!path.exists());
}

#[test]
fn invalid_cancelled_and_incomplete_uploads_cannot_be_installed() {
    let uploads = Uploads::default();
    assert_eq!(uploads.begin("phone".into(), 0, 0), Err(Error::InvalidApk));
    assert_eq!(
        uploads.begin("phone".into(), 0, MAX_APK + 1),
        Err(Error::ApkTooLarge)
    );
    let id = uploads.begin("phone".into(), 0, 100).unwrap();
    assert_eq!(uploads.write(id, 0, "%%%".into()), Err(Error::Transfer));
    assert_eq!(
        uploads.write(id, 0, STANDARD.encode(b"junk")),
        Err(Error::InvalidApk)
    );
    assert_eq!(
        uploads.write(id, 0, STANDARD.encode(vec![0; CHUNK + 1])),
        Err(Error::Transfer)
    );
    uploads.write(id, 0, STANDARD.encode(ZIP_HEADER)).unwrap();
    assert!(matches!(uploads.take(id), Err(Error::Transfer)));
    let id = uploads.begin("phone".into(), 0, 4).unwrap();
    let path = uploads.0.lock().uploads[&id].file.path().to_owned();
    uploads.cancel(id);
    uploads.cancel(id);
    assert!(!path.exists());
    assert_eq!(
        uploads.write(id, 0, STANDARD.encode(ZIP_HEADER)),
        Err(Error::Transfer)
    );
    for _ in 0..MAX_UPLOADS {
        uploads.begin("phone".into(), 0, 4).unwrap();
    }
    assert_eq!(uploads.begin("phone".into(), 0, 4), Err(Error::Transfer));
    uploads.clear();
    assert!(uploads.0.lock().uploads.is_empty());
}
