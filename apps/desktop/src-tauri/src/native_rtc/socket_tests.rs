use super::*;
use crate::native_rtc::udp;
use std::{
    collections::HashSet,
    net::{SocketAddr, UdpSocket},
    sync::Arc,
};
use tokio::time::{sleep, timeout};
use webrtc::{
    api::setting_engine::SettingEngine,
    ice::network_type::NetworkType,
    stun::{
        message::{Message, BINDING_SUCCESS},
        xoraddr::XorMappedAddress,
    },
    util::vnet::{interface::Interface, net::Net},
};

async fn addresses(peer: &Peer) -> Vec<SocketAddr> {
    let description = peer.rtc.local_description().await.unwrap();
    let mut addresses: Vec<_> = description
        .sdp
        .lines()
        .filter(|line| line.starts_with("a=candidate:") && line.contains(" typ host"))
        .map(|line| {
            let mut fields = line.split_whitespace().skip(4);
            let ip = fields.next().unwrap().parse().unwrap();
            let port = fields.next().unwrap().parse().unwrap();
            SocketAddr::new(ip, port)
        })
        .collect();
    // SDP repeats the transport for both RTP and RTCP components.
    addresses.sort_unstable();
    addresses.dedup();
    assert!(!addresses.is_empty());
    addresses
}

async fn assert_released(addresses: Vec<SocketAddr>) {
    for address in addresses {
        timeout(Duration::from_secs(2), async {
            while let Err(error) = UdpSocket::bind(address) {
                assert_eq!(
                    error.kind(),
                    std::io::ErrorKind::AddrInUse,
                    "{address}: {error}"
                );
                sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap_or_else(|_| panic!("ICE socket {address} is still bound"));
    }
}

async fn start_offer(peer: &Arc<Peer>) {
    peer.create_channel(ChannelSpec {
        key: uuid::Uuid::new_v4().to_string(),
        label: "codex-chat-v1".into(),
        negotiated: None,
    })
    .await
    .unwrap();
    peer.rtc
        .set_local_description(peer.rtc.create_offer(None).await.unwrap())
        .await
        .unwrap();
}

async fn offer(peer: &Arc<Peer>) -> Vec<SocketAddr> {
    let mut done = peer.rtc.gathering_complete_promise().await;
    start_offer(peer).await;
    timeout(Duration::from_secs(5), done.recv()).await.unwrap();
    addresses(peer).await
}

#[tokio::test]
async fn abandoned_offers_release_their_actual_udp_ports() {
    for _ in 0..5 {
        let peer = local_peer().await;
        let ports = offer(&peer).await;
        assert!(ports.iter().all(|addr| UdpSocket::bind(addr).is_err()));
        peer.close().await;
        assert_released(ports).await;
    }
}

#[tokio::test]
async fn closing_established_peers_releases_ports_even_with_outstanding_handles() {
    let mut retained = Vec::new();
    for _ in 0..5 {
        let (left, right, ports) = established_pair().await;
        tokio::join!(left.close(), right.close());
        retained.push((left, right));
        assert_released(ports).await;
    }
}

#[tokio::test]
async fn dropping_established_peers_after_close_releases_ports() {
    let (left, right, ports) = established_pair().await;
    tokio::join!(left.close(), right.close());
    drop((left, right));
    assert_released(ports).await;
}

async fn established_pair() -> (Arc<Peer>, Arc<Peer>, Vec<SocketAddr>) {
    let left = local_peer().await;
    let right = local_peer().await;
    left.create_channel(ChannelSpec {
        key: uuid::Uuid::new_v4().to_string(),
        label: "codex-chat-v1".into(),
        negotiated: None,
    })
    .await
    .unwrap();
    connect(&left, &right).await;
    wait_open(&left).await;
    let mut ports = addresses(&left).await;
    ports.extend(addresses(&right).await);
    (left, right, ports)
}

async fn server_peer(
    server: SocketAddr,
    relay_only: bool,
    mut settings: SettingEngine,
) -> Arc<Peer> {
    let mut config = configuration();
    config.relay_only = relay_only;
    let scheme = if relay_only { "turn" } else { "stun" };
    config.ice_servers.push(IceServer {
        urls: vec![format!("{scheme}:{server}")],
        username: "fixture".into(),
        credential: "fixture".into(),
    });
    settings.set_network_types(vec![NetworkType::Udp4]);
    Peer::configured(config, settings).await.unwrap()
}

async fn close_during_gathering(relay_only: bool) {
    let server = tokio::net::UdpSocket::bind("127.0.0.1:0").await.unwrap();
    let peer = server_peer(
        server.local_addr().unwrap(),
        relay_only,
        SettingEngine::default(),
    )
    .await;
    start_offer(&peer).await;
    let mut buf = [0u8; 1500];
    let (_, source) = timeout(Duration::from_secs(3), server.recv_from(&mut buf))
        .await
        .unwrap()
        .unwrap();
    let wildcard = SocketAddr::from(([0; 4], source.port()));
    assert!(UdpSocket::bind(wildcard).is_err());
    timeout(Duration::from_secs(2), peer.close()).await.unwrap();
    assert_released(vec![wildcard]).await;
}

#[tokio::test]
async fn close_cancels_stalled_stun_lookup() {
    close_during_gathering(false).await;
}

#[tokio::test]
async fn close_cancels_stalled_turn_allocation() {
    close_during_gathering(true).await;
}

fn multi_interface_settings(ipv6: bool) -> SettingEngine {
    filtered_interfaces(ipv6, Vec::new())
}

fn filtered_interfaces(ipv6: bool, excluded: Vec<std::net::IpAddr>) -> SettingEngine {
    let mut settings = udp::filtered_settings(excluded);
    let interfaces = (1..=6)
        .map(|id| {
            let addr = if ipv6 {
                format!("[2001:db8::{id}]:0")
            } else {
                format!("192.0.2.{id}:0")
            };
            let net = Interface::convert(addr.parse().unwrap(), None).unwrap();
            Interface::new(format!("test-{id}"), vec![net])
        })
        .collect();
    settings.set_vnet(Some(Arc::new(Net::Ifs(interfaces))));
    settings.set_network_types(vec![if ipv6 {
        NetworkType::Udp6
    } else {
        NetworkType::Udp4
    }]);
    settings
}

fn shared_binding(ports: &[SocketAddr]) -> SocketAddr {
    let ips: HashSet<_> = ports.iter().map(SocketAddr::ip).collect();
    assert_eq!(ips.len(), 6, "all network interfaces must remain visible");
    assert!(ports.iter().all(|addr| addr.port() == ports[0].port()));
    let mut wildcard = ports[0];
    wildcard.set_ip(if wildcard.is_ipv4() {
        [0; 4].into()
    } else {
        [0; 16].into()
    });
    assert!(UdpSocket::bind(wildcard).is_err());
    wildcard
}

#[tokio::test]
async fn host_port_is_shared_per_family_and_never_across_peers() {
    for ipv6 in [false, true] {
        if ipv6 && UdpSocket::bind("[::]:0").is_err() {
            continue;
        }
        let new_peer = || Peer::configured(configuration(), multi_interface_settings(ipv6));
        let first = new_peer().await.unwrap();
        let second = new_peer().await.unwrap();
        let a = shared_binding(&offer(&first).await);
        let b = shared_binding(&offer(&second).await);
        assert_ne!(a, b);
        first.close().await;
        assert_released(vec![a]).await;
        assert!(UdpSocket::bind(b).is_err());
        second.close().await;
        assert_released(vec![b]).await;
    }
}

async fn answer_stun(server: &tokio::net::UdpSocket) -> SocketAddr {
    let mut buf = [0; 1500];
    let (n, source) = server.recv_from(&mut buf).await.unwrap();
    let mut request = Message::new();
    request.raw = buf[..n].to_vec();
    request.decode().unwrap();
    let mut response = Message::new();
    let mapped = XorMappedAddress {
        ip: [203, 0, 113, 8].into(),
        port: 32100,
    };
    response
        .build(&[
            Box::new(request),
            Box::new(BINDING_SUCCESS),
            Box::new(mapped),
        ])
        .unwrap();
    server.send_to(&response.raw, source).await.unwrap();
    SocketAddr::from(([0; 4], source.port()))
}

#[tokio::test]
async fn shared_ports_keep_server_reflexive_candidates_and_release_both_sockets() {
    let server = tokio::net::UdpSocket::bind("127.0.0.1:0").await.unwrap();
    let peer = server_peer(
        server.local_addr().unwrap(),
        false,
        multi_interface_settings(false),
    )
    .await;
    let (ports, stun) = tokio::join!(
        offer(&peer),
        timeout(Duration::from_secs(3), answer_stun(&server))
    );
    let stun = stun.unwrap();
    let host = shared_binding(&ports);
    assert_ne!(host, stun);
    let description = peer.rtc.local_description().await.unwrap();
    assert!(description.sdp.contains("203.0.113.8 32100 typ srflx"));
    assert!(UdpSocket::bind(stun).is_err());
    peer.close().await;
    assert_released(vec![host, stun]).await;
}

#[tokio::test]
async fn chat_ice_only_gathers_addresses_of_the_selected_ip_family() {
    use crate::native_rtc::model::{IpFamily as Family, RtcFilter};
    for family in [Family::Ipv4, Family::Ipv6, Family::All] {
        let mut settings = udp::chat_settings(RtcFilter {
            family,
            excluded: Vec::new(),
        });
        let interfaces = [
            "192.0.2.1:0",
            "192.0.2.2:0",
            "[2001:db8::1]:0",
            "[2001:db8::2]:0",
        ]
        .into_iter()
        .map(|address| {
            let net = Interface::convert(address.parse().unwrap(), None).unwrap();
            Interface::new(address.to_owned(), vec![net])
        })
        .collect();
        settings.set_vnet(Some(Arc::new(Net::Ifs(interfaces))));
        let peer = Peer::configured(configuration(), settings).await.unwrap();
        let hosts = offer(&peer).await;
        assert_eq!(
            hosts.iter().any(SocketAddr::is_ipv4),
            family != Family::Ipv6
        );
        assert_eq!(
            hosts.iter().any(SocketAddr::is_ipv6),
            family != Family::Ipv4
        );
        peer.close().await;
    }
}

#[tokio::test]
async fn filtered_ice_omits_excluded_host_and_mapped_candidates() {
    let server = tokio::net::UdpSocket::bind("127.0.0.1:0").await.unwrap();
    let excluded = vec!["192.0.2.2".parse().unwrap(), "203.0.113.8".parse().unwrap()];
    let peer = server_peer(
        server.local_addr().unwrap(),
        false,
        filtered_interfaces(false, excluded),
    )
    .await;
    let (ports, stun) = tokio::join!(
        offer(&peer),
        timeout(Duration::from_secs(3), answer_stun(&server))
    );
    stun.unwrap();
    assert_eq!(ports.len(), 5);
    let sdp = peer.rtc.local_description().await.unwrap().sdp;
    assert!(!sdp.contains("192.0.2.2 ") && !sdp.contains("203.0.113.8 "));
    assert!(sdp.contains("192.0.2.3 "));
    peer.close().await;
}

#[tokio::test]
async fn filtering_every_source_prevents_wildcard_stun_fallback() {
    let server = tokio::net::UdpSocket::bind("127.0.0.1:0").await.unwrap();
    let mut excluded: Vec<_> = (1..=6)
        .map(|id| std::net::IpAddr::from([192, 0, 2, id]))
        .collect();
    excluded.push([127, 0, 0, 1].into());
    let peer = server_peer(
        server.local_addr().unwrap(),
        false,
        filtered_interfaces(false, excluded),
    )
    .await;
    let mut done = peer.rtc.gathering_complete_promise().await;
    start_offer(&peer).await;
    timeout(Duration::from_secs(3), done.recv()).await.unwrap();
    let sdp = peer.rtc.local_description().await.unwrap().sdp;
    assert!(!sdp.contains("a=candidate:"));
    assert!(server.try_recv(&mut [0; 256]).is_err());
    peer.close().await;
}

#[tokio::test]
async fn explicit_address_filters_keep_per_interface_sockets() {
    let mut settings = udp::settings();
    settings.set_include_loopback_candidate(true);
    settings.set_ip_filter(Box::new(|ip| ip.is_loopback()));
    settings.set_network_types(vec![NetworkType::Udp4]);
    let peer = Peer::configured(configuration(), settings).await.unwrap();
    let ports = offer(&peer).await;
    assert!(ports.iter().all(|addr| addr.ip().is_loopback()));
    peer.close().await;
    assert_released(ports).await;
}

/// Exercises the machine's actual adapter list. CI may have no non-loopback IPv4 addresses.
#[tokio::test]
#[ignore = "requires an active IPv4 interface"]
async fn compare_real_adapter_bindings_and_exchange_chat_data() {
    let mut expected = None;
    for (mode, mut settings) in [
        ("per-address", SettingEngine::default()),
        ("shared", udp::settings()),
    ] {
        settings.set_network_types(vec![NetworkType::Udp4]);
        let left = Peer::configured(configuration(), settings.clone())
            .await
            .unwrap();
        let right = Peer::configured(configuration(), settings).await.unwrap();
        let spec = ChannelSpec {
            key: uuid::Uuid::new_v4().to_string(),
            label: "codex-chat-v1".into(),
            negotiated: None,
        };
        left.create_channel(spec.clone()).await.unwrap();
        timeout(Duration::from_secs(10), connect(&left, &right))
            .await
            .unwrap();
        wait_open(&left).await;
        let ports = addresses(&left).await;
        let unique: HashSet<_> = ports.iter().map(SocketAddr::port).collect();
        let ips: HashSet<_> = ports.iter().map(SocketAddr::ip).collect();
        println!(
            "{mode}: {} host addresses, {} UDP ports per peer",
            ports.len(),
            unique.len()
        );
        if let Some(expected) = &expected {
            assert_eq!(&ips, expected);
            let link_local = ips
                .iter()
                .filter(|ip| matches!(ip, std::net::IpAddr::V4(ip) if ip.is_link_local()))
                .count();
            assert!(unique.len() <= 1 + link_local);
        } else {
            expected = Some(ips);
        }
        let channel = left.channel(&spec.key).await.unwrap();
        channel
            .send(bytes::Bytes::from_static(b"loop test"), true)
            .await
            .unwrap();
        wait_for_text(&right).await;
        tokio::join!(left.close(), right.close());
        assert_released(ports).await;
    }
}

/// Unlike the synthetic interface tests this checks the OS-backed ICE allocator.
#[tokio::test]
#[ignore = "requires an active IPv4 interface"]
async fn real_adapter_chat_uses_one_selected_ipv4_and_no_excluded_source() {
    use crate::native_rtc::model::{IpFamily, RtcFilter};
    let baseline = Peer::configured(
        configuration(),
        udp::chat_settings(RtcFilter {
            family: IpFamily::Ipv4,
            excluded: Vec::new(),
        }),
    )
    .await
    .unwrap();
    let initial = offer(&baseline).await;
    baseline.close().await;
    let preferred = initial
        .iter()
        .map(SocketAddr::ip)
        .find(|ip| matches!(ip, std::net::IpAddr::V4(ip) if !ip.is_link_local()))
        .unwrap();
    let excluded = initial
        .iter()
        .map(SocketAddr::ip)
        .filter(|ip| *ip != preferred)
        .collect();
    let settings = udp::chat_settings(RtcFilter {
        family: IpFamily::Ipv4,
        excluded,
    });
    let left = Peer::configured(configuration(), settings.clone())
        .await
        .unwrap();
    let right = Peer::configured(configuration(), settings).await.unwrap();
    let spec = ChannelSpec {
        key: uuid::Uuid::new_v4().to_string(),
        label: "codex-chat-v1".into(),
        negotiated: None,
    };
    left.create_channel(spec.clone()).await.unwrap();
    timeout(Duration::from_secs(10), connect(&left, &right))
        .await
        .unwrap();
    wait_open(&left).await;
    for peer in [&left, &right] {
        let advertised = addresses(peer).await;
        assert!(advertised.iter().all(|addr| addr.ip() == preferred));
    }
    left.channel(&spec.key)
        .await
        .unwrap()
        .send(bytes::Bytes::from_static(b"loop test"), true)
        .await
        .unwrap();
    wait_for_text(&right).await;
    tokio::join!(left.close(), right.close());
}

async fn wait_for_text(right: &Peer) {
    timeout(Duration::from_secs(3), async {
        loop {
            let events = right.poll().await.unwrap();
            if events
                .iter()
                .any(|e| matches!(e, Event::Text { text, .. } if text == "loop test"))
            {
                break;
            }
        }
    })
    .await
    .unwrap();
}
