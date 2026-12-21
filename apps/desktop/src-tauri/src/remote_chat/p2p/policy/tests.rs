use super::*;
use serde_json::json;

fn source(ip: &str) -> LocalCandidate {
    LocalCandidate {
        ip: ip.parse().unwrap(),
        interfaces: Default::default(),
        ice_only: false,
    }
}

#[test]
fn missing_preferences_and_new_interfaces_are_enabled() {
    let defaults = Settings::default();
    assert_eq!(serde_json::from_str::<Settings>("{}").unwrap(), defaults);
    assert_eq!(
        serde_json::to_value(&defaults).unwrap(),
        json!({
            "webRtc":true, "nativeTcp":true, "easyTier":true, "protocol":"all", "family":"all", "addresses":{}
        })
    );
    assert_eq!(defaults.rtc_filter().unwrap(), RtcFilter::default());
    assert_eq!(defaults.tcp_sources().unwrap(), TcpSources::default());
    assert_eq!(defaults.traversal().unwrap(), CandidatePolicy::default());
    let partial: Settings = serde_json::from_value(json!({"nativeTcp":false})).unwrap();
    assert!(!partial.paths().native_tcp);
    assert!(partial.paths().web_rtc && partial.paths().easy_tier);
    assert!(partial.tcp_sources().is_err());
}

#[test]
fn address_rules_intersect_with_global_protocol_without_overwriting_user_choices() {
    let mut settings: Settings = serde_json::from_value(json!({
        "addresses": {
            "10.0.0.1": {"excluded":true},
            "10.0.0.2": {"protocol":"udp"},
            "2001:db8::1": {"protocol":"tcp"}
        }
    }))
    .unwrap();
    let candidates = [
        source("10.0.0.1"),
        source("10.0.0.2"),
        source("2001:db8::1"),
        source("fd00::2"),
    ];
    let tcp = vec![candidates[2].ip, candidates[3].ip];
    let udp = vec![candidates[1].ip, candidates[3].ip];
    assert_eq!(
        settings.sources(Protocol::Tcp, &candidates),
        Some(tcp.clone())
    );
    assert_eq!(
        settings.sources(Protocol::Udp, &candidates),
        Some(udp.clone())
    );
    assert_eq!(
        settings.rtc_filter().unwrap().excluded,
        [candidates[0].ip, candidates[2].ip]
    );
    assert_eq!(
        settings.paths().blocked_tcp,
        [candidates[0].ip, candidates[1].ip]
    );

    settings.protocol = Protocol::Tcp;
    assert!(settings.rtc_filter().is_err());
    assert!(settings.paths().native_tcp && settings.paths().easy_tier);
    assert_eq!(settings.sources(Protocol::Udp, &candidates), Some(vec![]));
    assert_eq!(settings.sources(Protocol::Tcp, &candidates), Some(tcp));
    settings.protocol = Protocol::Udp;
    assert!(settings.tcp_sources().is_err());
    assert!(settings.paths().web_rtc && settings.paths().easy_tier);
    assert_eq!(settings.sources(Protocol::Tcp, &candidates), Some(vec![]));
    assert_eq!(settings.sources(Protocol::Udp, &candidates), Some(udp));
}

#[test]
fn family_intersects_protocol_and_exclusions_and_never_falls_back_to_other_family() {
    let mut settings: Settings = serde_json::from_value(json!({
        "addresses": {
            "10.0.0.1": {"excluded":true},
            "10.0.0.2": {"protocol":"udp"},
            "2001:db8::1": {"protocol":"tcp"}
        }
    }))
    .unwrap();
    let candidates = [
        source("10.0.0.1"),
        source("10.0.0.2"),
        source("2001:db8::1"),
        source("fd00::2"),
    ];
    let change = |family| serde_json::from_value(json!({"kind":"family","family":family})).unwrap();
    settings.apply(change("ipv4")).unwrap();
    assert_eq!(settings.rtc_filter().unwrap().family, Family::Ipv4);
    assert_eq!(settings.sources(Protocol::Tcp, &candidates), Some(vec![]));
    assert_eq!(
        settings.sources(Protocol::Udp, &candidates),
        Some(vec![candidates[1].ip])
    );
    settings.apply(change("ipv6")).unwrap();
    assert_eq!(settings.paths().family, Family::Ipv6);
    assert_eq!(
        settings.sources(Protocol::Tcp, &candidates[..2]),
        Some(vec![])
    );
    assert_eq!(
        settings.sources(Protocol::Tcp, &candidates),
        Some(vec![candidates[2].ip, candidates[3].ip])
    );
    assert_eq!(
        settings.sources(Protocol::Udp, &candidates),
        Some(vec![candidates[3].ip])
    );
    settings
        .apply(Change::Protocol {
            protocol: Protocol::Udp,
        })
        .unwrap();
    assert_eq!(settings.sources(Protocol::Tcp, &candidates), Some(vec![]));
    settings.apply(change("all")).unwrap();
    assert_eq!(
        settings.sources(Protocol::Udp, &candidates),
        Some(vec![candidates[1].ip, candidates[3].ip])
    );
    let only_v6: Settings = serde_json::from_value(json!({"family":"ipv6"})).unwrap();
    assert_eq!(
        only_v6.sources(Protocol::Udp, &candidates[..2]),
        Some(vec![])
    );
    assert_eq!(only_v6.sources(Protocol::Tcp, &[]), Some(vec![]));
}

#[test]
fn independently_disabled_paths_remain_off_after_protocol_changes() {
    let mut settings = Settings::default();
    for method in [Method::WebRtc, Method::NativeTcp, Method::EasyTier] {
        settings
            .apply(Change::Method {
                method,
                enabled: false,
            })
            .unwrap();
    }
    for protocol in [Protocol::Tcp, Protocol::Udp, Protocol::All] {
        settings.apply(Change::Protocol { protocol }).unwrap();
        let paths = settings.paths();
        assert!(!paths.web_rtc && !paths.native_tcp && !paths.easy_tier);
        assert!(settings.rtc_filter().is_err());
        assert!(settings.tcp_sources().is_err());
        assert!(settings.traversal().is_err());
    }
}

#[test]
fn excluded_ips_keep_their_protocol_and_default_rules_are_removed() {
    let mut settings = Settings::default();
    let ip = "192.168.1.7".parse().unwrap();
    settings
        .apply(Change::Address {
            ip,
            protocol: Protocol::Tcp,
        })
        .unwrap();
    settings
        .apply(Change::Exclude { ip, excluded: true })
        .unwrap();
    assert_eq!(
        settings.sources(Protocol::Tcp, &[source("192.168.1.7")]),
        Some(vec![])
    );
    for protocol in [Protocol::Tcp, Protocol::Udp] {
        assert_eq!(
            settings.bindings(protocol, &[source("192.168.1.7")]),
            Some(vec![ip])
        );
    }
    let alias = "::ffff:192.168.1.7".parse().unwrap();
    settings
        .apply(Change::Exclude {
            ip: alias,
            excluded: false,
        })
        .unwrap();
    assert_eq!(settings.addresses[&ip].protocol, Protocol::Tcp);
    settings
        .apply(Change::Address {
            ip,
            protocol: Protocol::All,
        })
        .unwrap();
    assert!(settings.addresses.is_empty());
}

#[test]
fn invalid_or_non_unicast_edits_are_rejected() {
    for input in [
        json!({"kind":"method","method":"other","enabled":true}),
        json!({"kind":"protocol","protocol":"quic"}),
        json!({"kind":"family","family":"ipv5"}),
        json!({"kind":"address","ip":"host.example","protocol":"all"}),
        json!({"kind":"exclude","ip":"192.168.0.8:9","excluded":true}),
        json!({"kind":"reset","extra":true}),
    ] {
        assert!(serde_json::from_value::<Change>(input).is_err());
    }
    for ip in [
        "127.0.0.1",
        "0.0.0.0",
        "0.1.2.3",
        "240.0.0.1",
        "224.0.0.1",
        "::1",
        "::",
        "ff02::1",
        "255.255.255.255",
    ] {
        let edit = Change::Exclude {
            ip: ip.parse().unwrap(),
            excluded: true,
        };
        assert!(Settings::default().apply(edit).is_err(), "{ip}");
    }
}
