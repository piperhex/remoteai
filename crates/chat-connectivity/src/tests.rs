use super::*;
use easytier::common::config::{ConfigLoader, NetworkIdentity, TomlConfig};
use easytier::instance::factory::{create_native_instance, NativeCoreInstance};
use std::{sync::Arc, time::Duration};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

fn config(desktop: bool) -> Config {
    Config {
        session_id: "test-session".into(),
        secret: "ab".repeat(32),
        servers: vec!["udp://127.0.0.1:11010".into()],
        stun_servers: Vec::new(),
        desktop,
        expires_at: lease::now_ms() + 60_000,
    }
}

#[test]
fn second_path_keeps_the_grant_and_uses_a_distinct_matching_network() {
    let mut original = config(true);
    original.session_id = "x".repeat(128);
    let mut viewer = original.clone();
    viewer.desktop = false;
    let second = original.clone().second_path().unwrap();
    assert_eq!(viewer.second_path().unwrap().session_id, second.session_id);
    assert_ne!(original.session_id, second.session_id);
    assert_ne!(
        config(true).second_path().unwrap().session_id,
        second.session_id
    );
    assert_eq!(original.expires_at, second.expires_at);
    assert_eq!(original.secret, second.secret);
    assert!(second.core().is_ok());
    original.session_id = "../invalid".into();
    assert!(original.second_path().is_err());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn native_transport_opens_one_listener_per_available_family_and_protocol() {
    let core = config(true).core().unwrap();
    core.set_peers(Vec::new());
    let mut flags = core.get_flags();
    flags.disable_upnp = true;
    core.set_flags(flags);
    let instance = engine(core);
    let ipv6 = std::net::TcpListener::bind("[::]:0").is_ok()
        && std::net::UdpSocket::bind("[::]:0").is_ok();
    instance.start().await.unwrap();
    // Optional IPv6 listeners start in the background.
    let mut listeners = Vec::new();
    for _ in 0..100 {
        listeners = instance.running_listeners();
        if !ipv6
            || listeners
                .iter()
                .filter(|url| url.host_str() == Some("[::]"))
                .count()
                >= 2
        {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    instance.stop().await;
    for scheme in ["tcp", "udp"] {
        for host in ["0.0.0.0", "[::]"] {
            let count = listeners
                .iter()
                .filter(|url| url.scheme() == scheme && url.host_str() == Some(host))
                .count();
            if host == "0.0.0.0" || ipv6 {
                assert_eq!(count, 1, "{scheme} {host}: {listeners:?}");
            }
        }
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn connection_frames_survive_health_ticks_and_close_on_revocation() {
    let host = engine(local_core(true, "frames"));
    host.start().await.unwrap();
    let mut listener = host
        .data_plane_tcp_bind(config::CHAT_PORT, Duration::from_secs(3))
        .await
        .unwrap();
    let mut settings = config(false);
    settings.session_id = "frames".into();
    settings.servers = vec![endpoint(&host).to_string()];
    let client = Connection::start(settings).unwrap();
    let result = tokio::time::timeout(Duration::from_secs(15), async {
        let (mut socket, _) = listener.accept().await.unwrap();
        while !matches!(client.receive().await, Some(Event::Open)) {}
        client.send("你好，native".into()).await.unwrap();
        let size = socket.read_u32().await.unwrap() as usize;
        let mut bytes = vec![0; size];
        socket.read_exact(&mut bytes).await.unwrap();
        assert_eq!(String::from_utf8(bytes).unwrap(), "你好，native");
        socket.write_u32(5).await.unwrap();
        socket.write_all(b"r").await.unwrap();
        tokio::time::sleep(Duration::from_millis(600)).await;
        socket.write_all(b"eply").await.unwrap();
        loop {
            match client.receive().await {
                Some(Event::Data { text }) => {
                    assert_eq!(text, "reply");
                    break;
                }
                Some(Event::Status { .. } | Event::Diagnostic { .. } | Event::Punch { .. }) => {}
                event => panic!("Unexpected event: {event:?}"),
            }
        }
        client.close();
        while !matches!(client.receive().await, Some(Event::Closed) | None) {}
        assert!(client.send("after close".into()).await.is_err());
    })
    .await;
    client.close();
    host.stop().await;
    assert!(
        result.is_ok(),
        "framed connection or cancellation timed out"
    );
}

#[test]
fn replacing_a_mobile_bridge_never_resets_or_closes_its_successor() {
    use serde_json::{json, Value};
    fn call(request: Value) -> Value {
        serde_json::from_str(&bridge_call(&request.to_string())).unwrap()
    }
    let old =
        call(json!({"operation":"open","owner":"old","config":config(false)}))["data"].clone();
    let new =
        call(json!({"operation":"open","owner":"new","config":config(false)}))["data"].clone();
    assert!(old.is_string() && new.is_string());
    assert_ne!(old, new);
    for operation in ["media-open", "media-status", "media-close"] {
        assert!(call(
            json!({"operation":operation,"owner":"other","id":new,"view_id":"desktop-test"})
        )["error"]
            .is_string());
    }
    assert!(call(json!({"operation":"bulk-poll","owner":"other","id":new}))["error"].is_string());
    assert!(
        call(json!({"operation":"bulk-send","owner":"other","id":new,
        "generation":1,"data":"UkFOMQE="}))["error"]
            .is_string()
    );
    assert!(call(json!({"operation":"reset","owner":"old"}))["error"].is_null());
    assert!(call(json!({"operation":"close","id":old}))["error"].is_null());
    assert!(
        call(json!({"operation":"renew","id":new,"expires_at":lease::now_ms()+5000}))["error"]
            .is_null()
    );
    assert!(call(json!({"operation":"reset","owner":"new"}))["error"].is_null());
}

#[test]
fn rejects_untrusted_endpoint_formats_and_expired_grants() {
    for server in [
        "https://host:11010",
        "udp://user:secret@host:11010",
        "udp://host:80",
        "tcp://host:11010?token=secret",
        "tcp://host:11010/path",
    ] {
        let mut config = config(false);
        config.servers = vec![server.into()];
        assert!(config.validate().is_err());
    }
    let mut config = config(false);
    config.expires_at = lease::now_ms();
    assert!(config.validate().is_err());
}

#[tokio::test]
async fn native_lease_renewal_preserves_the_existing_owner_and_expiry_closes_it() {
    let (deadline, receiver) = tokio::sync::watch::channel(lease::now_ms() + 50);
    let task = tokio::spawn(lease::expired(receiver));
    deadline.send_replace(lease::now_ms() + 5000);
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert!(!task.is_finished());
    deadline.send_replace(lease::now_ms());
    tokio::time::timeout(Duration::from_secs(1), task)
        .await
        .unwrap()
        .unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn restricted_engines_exchange_chat_over_only_the_chosen_transport() {
    for host in ["127.0.0.1", "[::1]"] {
        if host == "[::1]" && std::net::TcpListener::bind("[::1]:0").is_err() {
            continue;
        }
        for protocol in ["tcp", "udp"] {
            exchange_restricted(host, protocol).await;
        }
    }
}

async fn exchange_restricted(address: &str, protocol: &str) {
    let ip = address.trim_matches(['[', ']']).parse().unwrap();
    let make = |desktop| {
        let core = local_core(desktop, "restricted");
        let allowed = |scheme| Some(if scheme == protocol { vec![ip] } else { vec![] });
        candidates::apply(
            &core,
            CandidatePolicy {
                tcp: allowed("tcp"),
                udp: allowed("udp"),
                ..Default::default()
            },
            None,
        )
        .unwrap();
        engine(core)
    };
    let host = make(true);
    let client = make(false);
    host.start().await.unwrap();
    client.start().await.unwrap();
    let result = tokio::time::timeout(Duration::from_secs(20), async {
        let listeners = host.running_listeners();
        let transport = listeners
            .iter()
            .filter(|url| matches!(url.scheme(), "tcp" | "udp"))
            .collect::<Vec<_>>();
        assert_eq!(transport.len(), 1, "{listeners:?}");
        let url = transport[0];
        assert_eq!(url.scheme(), protocol);
        assert_eq!(url.host_str(), Some(address));
        client.add_connector(url.clone()).unwrap();
        loop {
            let status = route::status(&client, "csw-host").await;
            if status.direct {
                assert_eq!(status.protocol.as_deref(), Some(protocol));
                break;
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
        round_trip(&host, &client).await;
    })
    .await;
    client.stop().await;
    host.stop().await;
    assert!(
        result.is_ok(),
        "restricted {protocol} chat over {address} timed out"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn excluding_every_host_keeps_outbound_rendezvous_without_publishing_listeners() {
    let ip = "127.0.0.1".parse().unwrap();
    let host = engine(local_core(true, "masked"));
    let core = local_core(false, "masked");
    candidates::apply(
        &core,
        CandidatePolicy {
            tcp: Some(vec![ip]),
            udp: Some(vec![ip]),
            blocked_tcp: vec![ip],
            blocked_udp: vec![ip],
        },
        None,
    )
    .unwrap();
    assert!(core.get_listeners().unwrap().is_empty());
    assert!(!core.get_flags().disable_udp_hole_punching);
    assert!(!core.get_flags().disable_tcp_hole_punching);
    let client = engine(core);
    host.start().await.unwrap();
    client.start().await.unwrap();
    let result = tokio::time::timeout(Duration::from_secs(15), async {
        client.add_connector(endpoint(&host)).unwrap();
        while !route::status(&client, "csw-host").await.direct {
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
        assert!(!client
            .running_listeners()
            .iter()
            .any(|url| matches!(url.scheme(), "tcp" | "udp")));
        round_trip(&host, &client).await;
    })
    .await;
    client.stop().await;
    host.stop().await;
    assert!(result.is_ok(), "outbound coordination timed out");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn userspace_native_engines_exchange_bidirectional_data_without_tun() {
    let host = engine(local_core(true, "round-trip"));
    let client = engine(local_core(false, "round-trip"));
    host.start().await.unwrap();
    client.start().await.unwrap();
    let result = tokio::time::timeout(Duration::from_secs(20), async {
        client.add_connector(endpoint(&host)).unwrap();
        while !route::status(&client, "csw-host").await.direct {
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
        round_trip(&host, &client).await;
        assert!(route::status(&host, "csw-client").await.direct);
        assert!(!route::status(&host, "unknown-peer").await.direct);
    })
    .await;
    client.stop().await;
    host.stop().await;
    assert!(result.is_ok(), "native userspace round trip timed out");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn two_native_paths_exchange_data_and_survive_a_single_shutdown() {
    let secondary = config(true).second_path().unwrap().session_id;
    let connection = |desktop, session| engine(local_core(desktop, session));
    let primary = (
        connection(true, "test-session"),
        connection(false, "test-session"),
    );
    let backup = (connection(true, &secondary), connection(false, &secondary));
    for (host, client) in [&primary, &backup] {
        host.start().await.unwrap();
        client.start().await.unwrap();
        client.add_connector(endpoint(host)).unwrap();
    }
    let result = tokio::time::timeout(Duration::from_secs(25), async {
        for (_, client) in [&primary, &backup] {
            while !route::status(client, "csw-host").await.direct {
                tokio::time::sleep(Duration::from_millis(25)).await;
            }
        }
        tokio::join!(
            round_trip(&primary.0, &primary.1),
            round_trip(&backup.0, &backup.1)
        );
        primary.1.stop().await;
        primary.0.stop().await;
        round_trip(&backup.0, &backup.1).await;
    })
    .await;
    backup.1.stop().await;
    backup.0.stop().await;
    assert!(result.is_ok(), "dual EasyTier round trip timed out");
}

pub(crate) fn local_core(desktop: bool, session: &str) -> TomlConfig {
    let mut settings = config(desktop);
    settings.session_id = session.into();
    let core = settings.core().unwrap();
    core.set_peers(Vec::new());
    core.set_listeners(vec!["tcp://127.0.0.1:0".parse().unwrap()]);
    let mut flags = core.get_flags();
    flags.disable_upnp = true;
    core.set_flags(flags);
    core
}

pub(crate) fn engine(core: TomlConfig) -> Arc<NativeCoreInstance> {
    create_native_instance(core).unwrap()
}

pub(crate) fn endpoint(engine: &NativeCoreInstance) -> url::Url {
    engine
        .running_listeners()
        .into_iter()
        .find(|url| url.scheme() == "tcp")
        .unwrap()
}

async fn round_trip(host: &NativeCoreInstance, client: &NativeCoreInstance) {
    let mut listener = host
        .data_plane_tcp_bind(config::CHAT_PORT, Duration::from_secs(3))
        .await
        .unwrap();
    let (connected, accepted) = tokio::join!(
        client.data_plane_tcp_connect(config(false).remote_address(), Duration::from_secs(3)),
        listener.accept()
    );
    let mut sending = connected.unwrap();
    let (mut receiving, _) = accepted.unwrap();
    sending.write_all(b"request").await.unwrap();
    let mut buffer = [0; 7];
    receiving.read_exact(&mut buffer).await.unwrap();
    assert_eq!(&buffer, b"request");
    receiving.write_all(b"reply").await.unwrap();
    let mut buffer = [0; 5];
    sending.read_exact(&mut buffer).await.unwrap();
    assert_eq!(&buffer, b"reply");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_incorrect_session_key_cannot_open_the_chat_stream() {
    let host = engine(local_core(true, "key-isolation"));
    let core = local_core(false, "key-isolation");
    core.set_network_identity(NetworkIdentity::new(
        "csw-key-isolation".into(),
        "cd".repeat(32),
    ));
    let client = engine(core);
    host.start().await.unwrap();
    client.start().await.unwrap();
    let _listener = host
        .data_plane_tcp_bind(config::CHAT_PORT, Duration::from_secs(3))
        .await
        .unwrap();
    let mut events = easytier::instance::factory::subscribe_native_instance_event(&host).unwrap();
    client.add_connector(endpoint(&host)).unwrap();
    let rejected = tokio::time::timeout(Duration::from_secs(5), async {
        while let Ok(event) = events.recv().await {
            if matches!(
                event,
                easytier::common::global_ctx::GlobalCtxEvent::ConnectionError(..)
            ) {
                return;
            }
        }
    })
    .await;
    // Peer metadata can briefly outlive the rejected socket; assert data-plane isolation, not snapshot timing.
    let connected = client
        .data_plane_tcp_connect(config(false).remote_address(), Duration::from_secs(2))
        .await;
    let direct = route::status(&client, "csw-host").await.direct;
    client.stop().await;
    host.stop().await;
    assert!(
        rejected.is_ok(),
        "an attempted handshake must reject the wrong key"
    );
    assert!(
        connected.is_err(),
        "the rejected key must never access application data"
    );
    assert!(!direct);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn coordinator_automatically_discovers_a_direct_path_without_signaled_peer_addresses() {
    let core = local_core(true, "auto-coordinator");
    core.set_network_identity(NetworkIdentity::new(
        "csw-auto-coordinator".into(),
        "ef".repeat(32),
    ));
    let mut flags = core.get_flags();
    flags.relay_network_whitelist = "csw-*".into();
    core.set_flags(flags);
    let coordinator = engine(core);
    let host_core = local_core(true, "auto-discovery");
    let client_core = local_core(false, "auto-discovery");
    // Discovery advertises usable interface addresses from wildcard listeners, as production does.
    for core in [&host_core, &client_core] {
        core.set_listeners(vec!["tcp://0.0.0.0:0".parse().unwrap()]);
    }
    let host = engine(host_core);
    let client = engine(client_core);
    coordinator.start().await.unwrap();
    host.start().await.unwrap();
    client.start().await.unwrap();
    host.add_connector(endpoint(&coordinator)).unwrap();
    client.add_connector(endpoint(&coordinator)).unwrap();
    let result = tokio::time::timeout(Duration::from_secs(30), async {
        while !route::status(&client, "csw-host").await.direct {
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        round_trip(&host, &client).await;
    })
    .await;
    client.stop().await;
    host.stop().await;
    coordinator.stop().await;
    assert!(result.is_ok(), "automatic direct discovery timed out");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn coordinator_exchanges_routes_but_never_relays_chat_data() {
    let coordinator_config = local_core(true, "no-relay-coordinator");
    coordinator_config.set_network_identity(NetworkIdentity::new(
        "csw-no-relay-coordinator".into(),
        "ef".repeat(32),
    ));
    let mut flags = coordinator_config.get_flags();
    flags.relay_network_whitelist = "csw-*".into();
    coordinator_config.set_flags(flags);
    let coordinator = engine(coordinator_config);
    let host_config = local_core(true, "no-relay");
    let client_config = local_core(false, "no-relay");
    for core in [&host_config, &client_config] {
        let mut flags = core.get_flags();
        flags.disable_p2p = true;
        core.set_flags(flags);
    }
    let host = engine(host_config);
    let client = engine(client_config);
    coordinator.start().await.unwrap();
    host.start().await.unwrap();
    client.start().await.unwrap();
    host.add_connector(endpoint(&coordinator)).unwrap();
    client.add_connector(endpoint(&coordinator)).unwrap();
    let result = tokio::time::timeout(Duration::from_secs(20), async {
        while !client
            .route_snapshots()
            .await
            .iter()
            .any(|route| route.hostname == "csw-host")
        {
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        assert!(!route::status(&client, "csw-host").await.direct);
        let _listener = host
            .data_plane_tcp_bind(config::CHAT_PORT, Duration::from_secs(3))
            .await
            .unwrap();
        assert!(client
            .data_plane_tcp_connect(config(false).remote_address(), Duration::from_secs(2))
            .await
            .is_err());
        // Explicitly establish the missing direct route: coordination must not have broken private-network auth.
        client.add_connector(endpoint(&host)).unwrap();
        while !route::status(&client, "csw-host").await.direct {
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        drop(_listener);
        round_trip(&host, &client).await;
    })
    .await;
    client.stop().await;
    host.stop().await;
    coordinator.stop().await;
    assert!(result.is_ok(), "coordinator route/data isolation timed out");
}
