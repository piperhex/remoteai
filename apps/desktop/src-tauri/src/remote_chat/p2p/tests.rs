use super::*;
use crate::native_rtc::IpFamily as Family;
use policy::{Method, Protocol};

#[test]
fn settings_are_atomic_local_and_preserve_unrelated_edits() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join(FILE_NAME);
    assert_eq!(load(&path).unwrap(), Settings::default());
    assert!(!path.exists());
    save(
        &path,
        Change::Protocol {
            protocol: Protocol::Udp,
        },
    )
    .unwrap();
    save(
        &path,
        Change::Family {
            family: Family::Ipv6,
        },
    )
    .unwrap();
    save(
        &path,
        Change::Method {
            method: Method::EasyTier,
            enabled: false,
        },
    )
    .unwrap();
    let ip = "fd00::7".parse().unwrap();
    save(&path, Change::Exclude { ip, excluded: true }).unwrap();
    let saved = Store::at(path.clone()).read().unwrap();
    assert!(!saved.paths().native_tcp);
    assert!(!saved.paths().easy_tier);
    assert_eq!(saved.paths().family, Family::Ipv6);
    assert_eq!(saved.rtc_filter().unwrap().excluded, [ip]);
    let other = root.path().join("other").join(FILE_NAME);
    assert_eq!(load(&other).unwrap(), Settings::default());
    save(&path, serde_json::from_str(r#"{"kind":"reset"}"#).unwrap()).unwrap();
    assert_eq!(load(&path).unwrap(), Settings::default());
}

#[test]
fn corrupt_settings_or_storage_errors_never_silently_reenable_a_disabled_path() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join(FILE_NAME);
    fs::write(&path, b"{").unwrap();
    assert!(load(&path).is_err());
    assert!(load(root.path()).is_err());
}
