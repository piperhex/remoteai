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
    assert!(!saved.paths().easy_tier);
    assert_eq!(saved.rtc_filter().unwrap().family, Family::Ipv6);
    assert_eq!(saved.rtc_filter().unwrap().excluded, [ip]);
    let other = root.path().join("other").join(FILE_NAME);
    assert_eq!(load(&other).unwrap(), Settings::default());
    save(&path, serde_json::from_str(r#"{"kind":"reset"}"#).unwrap()).unwrap();
    assert_eq!(load(&path).unwrap(), Settings::default());
}

#[test]
fn retiring_the_tcp_flag_preserves_existing_path_and_address_rules() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join(FILE_NAME);
    for enabled in [false, true] {
        let saved = serde_json::json!({
            "nativeTcp": enabled, "webRtc":false, "easyTier":false, "protocol":"tcp",
            "addresses":{"192.168.1.7":{"excluded":true}}
        });
        fs::write(&path, saved.to_string()).unwrap();
        let settings = load(&path).unwrap();
        assert!(!settings.paths().web_rtc && !settings.paths().easy_tier);
        assert!(!settings.probes(Protocol::Tcp));
        save(
            &path,
            Change::Family {
                family: Family::Ipv6,
            },
        )
        .unwrap();
        let updated: serde_json::Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        assert!(updated.get("nativeTcp").is_none());
        assert_eq!(updated["protocol"], "tcp");
        assert_eq!(updated["addresses"]["192.168.1.7"]["excluded"], true);
    }
    for invalid in [
        r#"{"nativeTcp":"yes"}"#,
        r#"{"nativeTcp":null}"#,
        r#"{"nativeTcp":false,"nativeTcp":true}"#,
        r#"{"nativeTcp":true,"easyTier":false,"easyTier":true}"#,
        r#"{"webRtc":false,"webRtc":true}"#,
        r#"{"nativeTcp":true,"unknown":false}"#,
    ] {
        fs::write(&path, invalid).unwrap();
        assert!(load(&path).is_err());
    }
}

#[test]
fn corrupt_settings_or_storage_errors_never_silently_reenable_a_disabled_path() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join(FILE_NAME);
    fs::write(&path, b"{").unwrap();
    assert!(load(&path).is_err());
    assert!(load(root.path()).is_err());
}
