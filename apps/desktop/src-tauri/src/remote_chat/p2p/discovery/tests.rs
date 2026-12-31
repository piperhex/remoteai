use super::*;
use serde_json::json;
use std::io::ErrorKind;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, UdpSocket},
};
use webrtc::stun::{
    message::{Message, BINDING_REQUEST, BINDING_SUCCESS},
    xoraddr::XorMappedAddress,
};

fn reply(packet: &[u8], mapped: &str) -> Vec<u8> {
    let mut request = Message::new();
    request.raw = packet.to_vec();
    request.decode().unwrap();
    assert_eq!(request.typ, BINDING_REQUEST);
    let address = XorMappedAddress {
        ip: mapped.parse().unwrap(),
        port: 31500,
    };
    let mut response = Message::new();
    response
        .build(&[
            Box::new(request),
            Box::new(BINDING_SUCCESS),
            Box::new(address),
        ])
        .unwrap();
    response.raw
}

async fn serve_udp(socket: &UdpSocket, mapped: &str) {
    let mut request = [0; 1200];
    let (n, source) = socket.recv_from(&mut request).await.unwrap();
    socket
        .send_to(&reply(&request[..n], mapped), source)
        .await
        .unwrap();
}

async fn serve_tcp(listener: &TcpListener, mapped: &str) {
    let (mut socket, _) = listener.accept().await.unwrap();
    let mut request = [0; 20];
    socket.read_exact(&mut request).await.unwrap();
    let response = reply(&request, mapped);
    for chunk in response.chunks(7) {
        socket.write_all(chunk).await.unwrap();
    }
}

// Windows can assign consecutive ephemeral UDP ports that are reserved for TCP.
// Keep both listeners bound to the same port throughout the test, without a probe/rebind gap.
async fn dual_listeners() -> (UdpSocket, TcpListener) {
    const MAX_ATTEMPTS: usize = 32;
    const FIRST_UNPRIVILEGED_PORT: u16 = 1024;
    let mut last = None;
    for _ in 0..MAX_ATTEMPTS {
        let port = rand::random_range(FIRST_UNPRIVILEGED_PORT..=u16::MAX);
        let addr = (Ipv4Addr::LOCALHOST, port);
        match tokio::try_join!(UdpSocket::bind(addr), TcpListener::bind(addr)) {
            Ok(pair) => return pair,
            Err(error) => match error.kind() {
                ErrorKind::AddrInUse | ErrorKind::PermissionDenied => last = Some((port, error)),
                _ => panic!("Unexpected bind error on port {port}: {error}"),
            },
        }
    }
    panic!("No shared UDP and TCP loopback port available. Last bind error: {last:?}");
}

#[tokio::test]
async fn excluded_hosts_do_not_suppress_tcp_udp_or_additional_exits() {
    let (first, tcp) = dual_listeners().await;
    let second = UdpSocket::bind("127.0.0.1:0").await.unwrap();
    let servers = Servers::parse(&json!({
        "iceServers":[{"urls":[format!("stun:{}",first.local_addr().unwrap()),
            format!("stun:{}",second.local_addr().unwrap()),format!("stun:{}",first.local_addr().unwrap())]}],
        "nativeTraversal":{"stunServers":[tcp.local_addr().unwrap().to_string()]}
    }));
    let settings = serde_json::from_value(json!({"addresses":{
        "127.0.0.1":{"excluded":true}, "203.0.113.8":{"excluded":true}
    }}))
    .unwrap();
    let plan = Plan::new(
        settings,
        servers,
        ["127.0.0.1".parse().unwrap()].into_iter(),
    );
    let discovery = Discovery::default();
    let both = async {
        tokio::join!(
            discovery.lookup(plan.clone()),
            discovery.lookup(plan.clone())
        )
    };
    let ((report, viewer), ..) = timeout(Duration::from_secs(4), async {
        tokio::join!(
            both,
            serve_udp(&first, "203.0.113.8"),
            serve_udp(&second, "203.0.113.9"),
            serve_tcp(&tcp, "203.0.113.8")
        )
    })
    .await
    .unwrap();
    assert_eq!(report.status, Status::Complete);
    assert_eq!(report.mappings, viewer.mappings);
    assert_eq!(report.mappings.len(), 3);
    assert_eq!(
        report
            .mappings
            .iter()
            .filter(|item| item.ip.to_string() == "203.0.113.8")
            .count(),
        2
    );
    assert!(first.try_recv(&mut [0; 200]).is_err());
}

#[tokio::test]
async fn actual_ipv6_binding_and_missing_interface_inventory() {
    let Ok(socket) = UdpSocket::bind("[::1]:0").await else {
        return;
    };
    let servers = Servers::parse(
        &json!({"iceServers":[{"urls":[format!("stun:{}",socket.local_addr().unwrap())]}]}),
    );
    let plan = Plan::new(
        serde_json::from_value(json!({"family":"ipv6"})).unwrap(),
        servers,
        std::iter::empty(),
    );
    let (report, _) = timeout(Duration::from_secs(3), async {
        tokio::join!(plan.run(), serve_udp(&socket, "2001:db8::3"))
    })
    .await
    .unwrap();
    assert_eq!(report.status, Status::Complete);
    let item = report.mappings.first().unwrap();
    assert_eq!(item.source, IpAddr::V6(Ipv6Addr::LOCALHOST));
    assert_eq!(item.ip.to_string(), "2001:db8::3");
}

#[tokio::test]
async fn global_filters_and_disabled_paths_do_not_probe_unselected_targets() {
    let servers = Servers::parse(&json!({
        "iceServers":[{"urls":["stun:[::1]:3478","stun:127.0.0.1:3478","turn:relay.example:3478"]}],
        "tcpPunch":{"servers":[{"host":"127.0.0.1","port":9999}]},
        "nativeTraversal":{"stunServers":["127.0.0.1:3478","[::1]:3478"]}
    }));
    let plan = |settings| {
        Plan::new(
            serde_json::from_value(settings).unwrap(),
            servers.clone(),
            std::iter::empty(),
        )
    };
    let disabled = plan(json!({"webRtc":false,"easyTier":false}));
    assert_eq!(disabled.run().await.status, Status::Disabled);
    let rtc_only = plan(json!({"protocol":"tcp","easyTier":false}));
    assert!(rtc_only.targets.is_empty());
    assert_eq!(rtc_only.run().await.status, Status::Disabled);
    let tcp = plan(json!({"protocol":"tcp","family":"ipv4"}));
    assert_eq!(
        tcp.resolve().await,
        BTreeSet::from([("127.0.0.1:3478".parse().unwrap(), Protocol::Tcp)])
    );
    let udp = plan(json!({"easyTier":false,"family":"ipv6"}));
    assert_eq!(
        udp.resolve().await,
        BTreeSet::from([("[::1]:3478".parse().unwrap(), Protocol::Udp)])
    );
    assert_eq!(plan(json!({})).targets.len(), 4);
}

#[tokio::test]
async fn invalid_replies_and_stalled_endpoints_preserve_other_results() {
    let bad = UdpSocket::bind("127.0.0.1:0").await.unwrap();
    let (good, tcp) = dual_listeners().await;
    let settings = Settings::default();
    let servers = Servers::parse(&json!({
        "iceServers":[{"urls":[format!("stun:{}",bad.local_addr().unwrap()),
            format!("stun:{}",good.local_addr().unwrap())]}],
        "nativeTraversal":{"stunServers":[tcp.local_addr().unwrap().to_string()]}
    }));
    let plan = Plan::new(settings, servers, std::iter::empty());
    let invalid = async {
        let mut request = [0; 1200];
        let (n, source) = bad.recv_from(&mut request).await.unwrap();
        let mut response = reply(&request[..n], "203.0.113.9");
        response[9] ^= 1;
        bad.send_to(&response, source).await.unwrap();
        serve_udp(&bad, "127.0.0.1").await;
    };
    let (report, ..) = timeout(Duration::from_secs(4), async {
        tokio::join!(plan.run(), invalid, serve_udp(&good, "203.0.113.8"))
    })
    .await
    .unwrap();
    assert_eq!(report.status, Status::Partial);
    assert_eq!(report.mappings.len(), 1);
    assert_eq!(
        report.mappings.first().unwrap().ip.to_string(),
        "203.0.113.8"
    );
}

#[test]
fn complete_requires_each_requested_protocol_on_each_source() {
    let lan = "192.168.1.7".parse().unwrap();
    let vpn = "10.8.0.2".parse().unwrap();
    let servers = Servers::legacy(Some("https://pc.example")).unwrap();
    let plan = Plan::new(Settings::default(), servers, [lan, vpn].into_iter());
    let route = |source, protocol| Mapping {
        source,
        protocol,
        ip: "203.0.113.7".parse().unwrap(),
    };
    let mut mappings = BTreeSet::from([route(lan, Protocol::Tcp), route(vpn, Protocol::Udp)]);
    assert!(!plan.covers_routes(&mappings));
    mappings.insert(route(lan, Protocol::Udp));
    mappings.insert(route(vpn, Protocol::Tcp));
    assert!(plan.covers_routes(&mappings));
}

#[test]
fn legacy_discovery_never_substitutes_an_unrelated_cloud() {
    assert!(Servers::legacy(None).is_none());
    let custom = Servers::legacy(Some("https://pc.example/custom")).unwrap();
    let settings = Settings::default();
    let targets = custom.targets(&settings);
    assert_eq!(targets.len(), 2);
    assert!(targets
        .iter()
        .all(|(target, _)| target.host == "pc.example" && target.port == 3478));
}

#[tokio::test]
#[ignore = "contacts the configured first-party cloud's public STUN service"]
async fn real_cloud_bindings_after_excluding_every_local_candidate() {
    let servers = Servers::legacy(Some(crate::models::DEFAULT_CLOUD_BASE_URL)).unwrap();
    let mut settings = Settings::default();
    let mut sources = Vec::new();
    for candidate in csw_chat_connectivity::local_candidates().unwrap() {
        settings
            .apply(policy::Change::Exclude {
                ip: candidate.ip,
                excluded: true,
            })
            .unwrap();
        if !candidate.ice_only {
            sources.push(candidate.ip);
        }
    }
    let plan = Plan::new(settings, servers, sources.into_iter());
    let report = plan.run().await;
    let protocols = report
        .mappings
        .iter()
        .map(|item| item.protocol)
        .collect::<BTreeSet<_>>();
    let exits = report
        .mappings
        .iter()
        .map(|item| item.ip)
        .collect::<BTreeSet<_>>();
    println!(
        "{} local IPs, {} distinct observed IPs, successful protocols: {protocols:?}",
        plan.sources.len(),
        exits.len()
    );
    assert!(!exits.is_empty());
}
