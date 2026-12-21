use super::{authority::Address, ClientSession, State};
use serde_json::json;

fn paired(kind: &str) -> serde_json::Value {
    json!({"type":kind,"sessionId":"remote-session","expiresAt":u64::MAX,
        "tcpPunch":{"servers":[{"host":"discovery.example","port":3478}]}})
}

fn candidates(generation: u64) -> serde_json::Value {
    json!({"type":"signal","sessionId":"remote-session","payload":{
        "kind":"tcp","generation":generation,"addresses":[{"host":"192.168.1.8","port":45000}]}})
}

#[tokio::test]
async fn a_disabled_pc_chat_path_is_denied_without_affecting_assistance() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("settings.json");
    std::fs::write(&path, r#"{"nativeTcp":false,"easyTier":false}"#).unwrap();
    let state = State::with_settings(crate::remote_chat::p2p::Store::at(path));
    let mut client = ClientSession::new(state.client_authority.clone(), "viewer".into());
    let mut frame = paired("paired");
    frame["nativeTraversal"] = json!({"secret":"ab".repeat(32), "servers":["udp://example.test:11010"],
        "stunServers":["stun.example.test:3478"]});
    client.receive(&frame).unwrap();
    let open = || {
        state.open_owned(
            "remote-session".into(),
            0,
            tauri::ipc::Channel::new(|_| Ok(())),
            Some("viewer".into()),
        )
    };
    assert!(matches!(open().await, Err(super::Error::Denied)));
    drop(client);
    let mut client = ClientSession::new(state.client_authority.clone(), "viewer".into());
    frame["assistanceId"] = json!(uuid::Uuid::new_v4().to_string());
    client.receive(&frame).unwrap();
    let id = open().await.unwrap();
    assert!(state.group(&id).await.unwrap().sources.bind.is_none());
    assert!(
        !state
            .client_authority
            .native_config("remote-session")
            .unwrap()
            .agent_hub
    );
}

#[tokio::test]
async fn hosted_paths_cannot_replace_another_viewers_or_the_local_hosts_connections() {
    let state = State::default();
    let mut client = ClientSession::new(state.client_authority.clone(), "viewer-a".into());
    client.receive(&paired("paired")).unwrap();
    let events = || tauri::ipc::Channel::new(|_| Ok(()));
    let id = state
        .open_owned(
            "remote-session".into(),
            0,
            events(),
            Some("viewer-a".into()),
        )
        .await
        .unwrap();
    assert!(state
        .open_owned(
            "remote-session".into(),
            1,
            events(),
            Some("viewer-b".into())
        )
        .await
        .is_err());
    assert!(state.group(&id).await.is_ok());
    assert!(state
        .client_authority
        .require_owner("remote-session", "viewer-a")
        .is_ok());
    assert!(state
        .client_authority
        .require_owner("remote-session", "viewer-b")
        .is_err());
    let mut host = paired("peer-open");
    host["sessionId"] = json!("local-session");
    state.authority.receive(&host).unwrap();
    assert!(state
        .open_owned("local-session".into(), 0, events(), Some("viewer-a".into()))
        .await
        .is_err());
    drop(client);
    assert!(state
        .client_authority
        .require_owner("remote-session", "viewer-a")
        .is_err());
    assert!(state.group(&id).await.is_err());
}

#[test]
fn hosted_native_configuration_remains_owned_after_resume_and_revocation() {
    let state = State::default();
    let mut frame = paired("paired");
    frame["nativeTraversal"] = json!({"secret":"ab".repeat(32), "servers":["udp://example.test:11010"],
        "stunServers":["stun.example.test:3478"]});
    let mut client = ClientSession::new(state.client_authority.clone(), "viewer".into());
    client.receive(&frame).unwrap();
    let config = state
        .client_authority
        .native_config_owned("remote-session", Some("viewer"))
        .unwrap();
    assert!(!config.config.desktop);
    assert!(config.agent_hub);
    assert!(state
        .client_authority
        .native_config_owned("remote-session", Some("other"))
        .is_err());
    let mut resumed = ClientSession::new(state.client_authority.clone(), "resumed-viewer".into());
    frame["type"] = json!("resumed");
    resumed.receive(&frame).unwrap();
    assert!(state
        .client_authority
        .native_config_owned("remote-session", Some("viewer"))
        .is_err());
    drop(client);
    assert!(state
        .client_authority
        .native_config_owned("remote-session", Some("resumed-viewer"))
        .is_ok());
    drop(resumed);
    assert!(state
        .client_authority
        .native_config("remote-session")
        .is_err());
}

#[tokio::test]
async fn pc_client_authorizes_before_ipc_and_revokes_its_groups_on_disconnect() {
    let state = State::default();
    let mut client = ClientSession::new(state.client_authority.clone(), "client".into());
    assert!(client.receive(&candidates(0)).is_err());
    client.receive(&paired("paired")).unwrap();
    client.receive(&candidates(0)).unwrap();
    let id = state
        .open(
            "remote-session".into(),
            0,
            tauri::ipc::Channel::new(|_| Ok(())),
        )
        .await
        .unwrap();
    let group = state.group(&id).await.unwrap();
    state.authority.clear().unwrap();
    assert!(
        state.group(&id).await.is_ok(),
        "host resets must not clear outgoing PC paths"
    );
    let peer = Address {
        host: "192.168.1.8".into(),
        port: 45000,
    };
    assert!(state
        .client_authority
        .allows("remote-session", 0, &peer)
        .is_ok());
    assert!(state
        .client_authority
        .allows("remote-session", 1, &peer)
        .is_err());
    drop(client);
    assert!(*group.grant.revoked.borrow());
    assert!(state.group(&id).await.is_err());
}

#[test]
fn stale_worker_cleanup_cannot_revoke_a_resumed_client() {
    let state = State::default();
    let mut old = ClientSession::new(state.client_authority.clone(), "old".into());
    old.receive(&paired("paired")).unwrap();
    old.receive(&candidates(12)).unwrap();
    let grant = state.client_authority.grant("remote-session", 12).unwrap();
    let mut resumed = ClientSession::new(state.client_authority.clone(), "new".into());
    resumed.receive(&paired("resumed")).unwrap();
    assert!(old.receive(&paired("resumed")).is_err());
    old.receive(&json!({"type":"peer-close","sessionId":"remote-session"}))
        .unwrap();
    drop(old);
    assert!(!*grant.revoked.borrow());
    assert!(state.client_authority.grant("remote-session", 12).is_ok());
    drop(resumed);
    assert!(*grant.revoked.borrow());
}

#[test]
fn resumed_client_can_restart_discovery_at_its_existing_ice_generation() {
    let state = State::default();
    let mut client = ClientSession::new(state.client_authority.clone(), "new".into());
    client.receive(&paired("resumed")).unwrap();
    assert!(state.client_authority.grant("remote-session", 37).is_ok());
    client.receive(&candidates(37)).unwrap();
    assert!(state.client_authority.grant("remote-session", 36).is_err());
    let arbitrary = Address {
        host: "192.168.1.9".into(),
        port: 45000,
    };
    assert!(state
        .client_authority
        .allows("remote-session", 37, &arbitrary)
        .is_err());
    let mut other = candidates(37);
    other["sessionId"] = json!("unrelated");
    assert!(client.receive(&other).is_err());
    client
        .receive(&json!({"type":"peer-close","sessionId":"remote-session"}))
        .unwrap();
    assert!(state.client_authority.grant("remote-session", 37).is_err());
}

#[test]
fn old_coordinators_do_not_grant_tcp_or_break_relay() {
    let state = State::default();
    let mut client = ClientSession::new(state.client_authority.clone(), "client".into());
    client
        .receive(&json!({"type":"paired","sessionId":"remote-session"}))
        .unwrap();
    client
        .receive(&json!({"type":"relay","sessionId":"remote-session","payload":"aabb"}))
        .unwrap();
    assert!(state.client_authority.grant("remote-session", 0).is_err());
}

#[tokio::test]
async fn pc_client_tcp_group_transfers_bytes_through_its_authorized_socket() {
    tcp_roundtrip(false).await;
    tcp_roundtrip(true).await;
}

async fn tcp_roundtrip(hosted: bool) {
    use tokio::io::AsyncReadExt;
    let server = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = Address {
        host: "127.0.0.1".into(),
        port: server.local_addr().unwrap().port(),
    };
    let state = State::default();
    let mut client = ClientSession::new(state.client_authority.clone(), "client".into());
    let mut frame = paired("paired");
    frame["tcpPunch"]["servers"] = json!([address]);
    client.receive(&frame).unwrap();
    let id = state
        .open_owned(
            "remote-session".into(),
            0,
            tauri::ipc::Channel::new(|_| Ok(())),
            hosted.then(|| "client".into()),
        )
        .await
        .unwrap();
    let group = state.group(&id).await.unwrap();
    let local_port = super::network::listen(group.clone(), false).await.unwrap();
    let socket_id = state.connect(&id, address.clone(), false).await.unwrap();
    let (mut stream, remote) = server.accept().await.unwrap();
    assert_eq!(remote.port(), local_port);
    // Park another dial between obtaining the listener and reserving a slot.
    // Stopping discovery must cancel that dial without closing the open stream.
    let slots = group.sockets.lock().await;
    let pending = super::network::connect(group.clone(), address, false);
    tokio::pin!(pending);
    assert!(futures_util::poll!(&mut pending).is_pending());
    super::network::unlisten(&group, false).await;
    drop(slots);
    assert!(matches!(pending.await, Err(super::Error::Closed)));
    assert_eq!(group.sockets.lock().await.len(), 1);
    let payload = vec![73; 4096];
    group.write(&socket_id, payload.clone()).await.unwrap();
    let mut received = vec![0; payload.len()];
    stream.read_exact(&mut received).await.unwrap();
    assert_eq!(received, payload);
    drop(client);
    assert!(state.group(&id).await.is_err());
    // Revocation closes the OS socket as well as refusing new IPC requests.
    let read = tokio::time::timeout(
        std::time::Duration::from_secs(2),
        stream.read(&mut received),
    )
    .await
    .unwrap();
    assert!(matches!(read, Ok(0) | Err(_)));
}
