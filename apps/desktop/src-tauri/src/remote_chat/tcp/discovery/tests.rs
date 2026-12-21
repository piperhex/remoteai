use super::*;
use crate::remote_chat::tcp::{network, State};
use serde_json::json;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpListener,
};
use webrtc::stun::{
    message::{Message, BINDING_SUCCESS},
    xoraddr::XorMappedAddress,
};

async fn server_reply(server: &TcpListener, mapped: IpAddr, port: u16) -> TcpStream {
    let (mut stream, observed) = server.accept().await.unwrap();
    assert_eq!(observed.port(), port);
    let mut bytes = [0; 20];
    stream.read_exact(&mut bytes).await.unwrap();
    let mut request = Message::new();
    request.raw = bytes.to_vec();
    request.decode().unwrap();
    let mut response = Message::new();
    response
        .build(&[
            Box::new(request),
            Box::new(BINDING_SUCCESS),
            Box::new(XorMappedAddress {
                ip: mapped,
                port: 44444,
            }),
        ])
        .unwrap();
    stream.write_all(&response.raw).await.unwrap();
    stream
}

async fn restricted_group(server: &TcpListener, blocked: Vec<IpAddr>) -> Arc<Group> {
    let state = State::default();
    state
        .authority
        .receive(
            &json!({"type":"peer-open","sessionId":"chat","expiresAt":u64::MAX,
        "tcpPunch":{"servers":[{"host":"127.0.0.1","port":server.local_addr().unwrap().port()}]}}),
        )
        .unwrap();
    let id = state
        .open("chat".into(), 0, tauri::ipc::Channel::new(|_| Ok(())))
        .await
        .unwrap();
    let mut group = state.groups.lock().await.remove(&id).unwrap();
    Arc::get_mut(&mut group).unwrap().sources = TcpSources {
        bind: Some(vec!["127.0.0.1".parse().unwrap()]),
        hosts: Some(vec![]),
        blocked,
    };
    group
}

#[tokio::test]
async fn early_public_candidate_awaits_the_same_mapping_and_late_calls_observe_shutdown() {
    let server = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let source = "127.0.0.1".parse().unwrap();
    let exit = "203.0.113.8".parse().unwrap();
    let group = restricted_group(&server, vec![source]).await;
    let port = network::listen(group.clone(), false).await.unwrap();
    let listener = group.listeners.lock().await[&false].clone();
    let peer = Address {
        host: "203.0.113.11".into(),
        port: 45000,
    };
    let (sources, mappings, _) = timeout(Duration::from_secs(3), async {
        tokio::join!(
            listener.outbound_sources(&group, &peer, false),
            discover(&group, false),
            server_reply(&server, exit, port)
        )
    })
    .await
    .unwrap();
    assert_eq!(sources.unwrap(), Some(vec![source]));
    assert_eq!(mappings.unwrap().len(), 1);
    network::unlisten(&group, false).await;
    assert!(matches!(
        listener.outbound_sources(&group, &peer, false).await,
        Err(Error::Closed)
    ));
    assert!(matches!(discover(&group, false).await, Err(Error::Closed)));
    group.cancel.send_replace(true);
}

#[tokio::test]
#[ignore = "requires an IPv4 NAT and the first-party TCP binding service"]
async fn real_cloud_tcp_listener_maps_when_all_local_ips_are_hidden() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("settings.json");
    let mut rules = serde_json::Map::new();
    for candidate in csw_chat_connectivity::local_candidates().unwrap() {
        rules.insert(candidate.ip.to_string(), json!({"excluded":true}));
    }
    std::fs::write(
        &path,
        json!({"addresses":rules,"family":"ipv4"}).to_string(),
    )
    .unwrap();
    let state = State::with_settings(crate::remote_chat::p2p::Store::at(path));
    state
        .authority
        .receive(&json!({
            "type":"peer-open","sessionId":"test","expiresAt":u64::MAX,
            "tcpPunch":{"servers":[{"host":"onepiper.cloud","port":3478}]}
        }))
        .unwrap();
    let id = state
        .open("test".into(), 0, tauri::ipc::Channel::new(|_| Ok(())))
        .await
        .unwrap();
    let group = state.group(&id).await.unwrap();
    assert!(group.addresses().await.unwrap().is_empty());
    network::listen(group.clone(), false).await.unwrap();
    let addresses = discover(&group, false).await.unwrap();
    println!(
        "0 published hosts, {} verified TCP mappings on the listening port",
        addresses.len()
    );
    assert!(!addresses.is_empty());
    assert!(addresses
        .iter()
        .all(|addr| !rules.contains_key(&addr.host) && addr.valid_peer()));
    network::unlisten(&group, false).await;
    state.stop(&id).await;
}

#[tokio::test]
async fn hidden_local_listener_only_admits_allowed_public_mappings_and_keeps_port() {
    for block_mapping in [false, true] {
        let server = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let source = "127.0.0.1".parse().unwrap();
        let exit = "203.0.113.8".parse().unwrap();
        let mut blocked = vec![source];
        if block_mapping {
            blocked.push(exit);
        }
        let group = restricted_group(&server, blocked).await;
        assert!(group.addresses().await.unwrap().is_empty());
        let port = network::listen(group.clone(), false).await.unwrap();
        let (result, mut server_socket) = timeout(Duration::from_secs(3), async {
            tokio::join!(discover(&group, false), server_reply(&server, exit, port))
        })
        .await
        .unwrap();
        let addresses = result.unwrap();
        assert_eq!(addresses.len(), usize::from(!block_mapping));
        if !block_mapping {
            assert_eq!(addresses[0].host, "203.0.113.8");
            assert_eq!(addresses[0].port, 44444);
        }
        assert_eq!(discover(&group, false).await.unwrap(), addresses);
        {
            let listeners = group.listeners.lock().await;
            let listener = listeners.get(&false).unwrap();
            let sources = |peer: &str| {
                listener
                    .peer_sources(&group.sources, peer.parse().unwrap())
                    .unwrap()
            };
            assert!(sources("192.168.1.20").is_empty());
            assert_eq!(sources("203.0.113.5").contains(&source), !block_mapping);
        }
        let mut incoming = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        assert!(matches!(
            timeout(Duration::from_secs(1), incoming.read_u8()).await,
            Ok(Err(_))
        ));
        network::unlisten(&group, false).await;
        assert!(matches!(
            timeout(Duration::from_secs(1), server_socket.read_u8()).await,
            Ok(Err(_))
        ));
        group.cancel.send_replace(true);
    }
}
