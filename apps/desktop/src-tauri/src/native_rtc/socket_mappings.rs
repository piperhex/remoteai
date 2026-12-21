use super::*;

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
async fn filtering_every_host_still_discovers_a_distinct_public_mapping() {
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
    let stun = timeout(Duration::from_secs(3), answer_stun(&server))
        .await
        .unwrap();
    timeout(Duration::from_secs(3), done.recv()).await.unwrap();
    let sdp = peer.rtc.local_description().await.unwrap().sdp;
    assert!(!sdp.contains(" typ host"));
    assert!(!sdp.contains("raddr 127.0.0.1"));
    assert!(sdp.contains("203.0.113.8 32100 typ srflx raddr 0.0.0.0 rport 0"));
    peer.close().await;
    assert_released(vec![stun]).await;
}

#[tokio::test]
async fn filtered_ipv6_stun_uses_the_selected_family_and_redacts_the_source() {
    let Ok(server) = tokio::net::UdpSocket::bind("[::1]:0").await else {
        return;
    };
    let mut excluded: Vec<_> = (1..=6)
        .map(|id| format!("2001:db8::{id}").parse().unwrap())
        .collect();
    excluded.push(std::net::Ipv6Addr::LOCALHOST.into());
    let peer = server_peer(
        server.local_addr().unwrap(),
        false,
        filtered_interfaces(true, excluded),
    )
    .await;
    let mut done = peer.rtc.gathering_complete_promise().await;
    start_offer(&peer).await;
    let stun = timeout(Duration::from_secs(3), answer_stun(&server))
        .await
        .unwrap();
    timeout(Duration::from_secs(3), done.recv()).await.unwrap();
    let sdp = peer.rtc.local_description().await.unwrap().sdp;
    assert!(!sdp.contains(" typ host"));
    assert!(!sdp.contains("raddr ::1"));
    assert!(sdp.contains("2001:db8:1::8 32100 typ srflx raddr :: rport 0"));
    peer.close().await;
    assert_released(vec![stun]).await;
}

#[tokio::test]
#[ignore = "requires an IPv4 NAT and the first-party UDP binding service"]
async fn real_cloud_ice_offer_keeps_only_verified_mappings_after_excluding_every_host() {
    let excluded: Vec<_> = Net::new(None)
        .get_interfaces()
        .await
        .iter()
        .flat_map(|iface| iface.addrs().iter().map(|addr| addr.addr().to_canonical()))
        .filter(|ip| ip.is_ipv4())
        .collect();
    assert!(!excluded.is_empty());
    let settings = udp::chat_settings(RtcFilter {
        family: IpFamily::Ipv4,
        excluded: excluded.clone(),
    });
    let mut config = configuration();
    config.ice_servers.push(IceServer {
        urls: vec!["stun:onepiper.cloud:3478".into()],
        username: String::new(),
        credential: String::new(),
    });
    let peer = Peer::configured(config, settings).await.unwrap();
    let mut done = peer.rtc.gathering_complete_promise().await;
    start_offer(&peer).await;
    timeout(Duration::from_secs(10), done.recv()).await.unwrap();
    let sdp = peer.rtc.local_description().await.unwrap().sdp;
    peer.close().await;
    assert!(!sdp.contains(" typ host"));
    let candidates: Vec<_> = sdp
        .lines()
        .filter(|line| line.starts_with("a=candidate:"))
        .collect();
    assert!(candidates
        .iter()
        .all(|line| line.contains(" typ srflx raddr 0.0.0.0 rport 0")));
    assert!(!candidates.is_empty());
    let ips: HashSet<_> = candidates
        .iter()
        .map(|line| {
            line.split_whitespace()
                .nth(4)
                .unwrap()
                .parse::<std::net::IpAddr>()
                .unwrap()
        })
        .collect();
    assert!(ips.iter().all(|ip| ip.is_ipv4() && !excluded.contains(ip)));
    println!(
        "0 host candidates, {} unique mapped IPv4 addresses in the ICE offer",
        ips.len()
    );
}
