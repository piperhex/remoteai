use super::*;
use serde_json::json;

fn traversal_frame(kind: &str) -> Value {
    json!({"type":kind,"sessionId":"remote-session","expiresAt":u64::MAX,
        "nativeTraversal":{"secret":"ab".repeat(32), "servers":["udp://example.test:11010"],
        "stunServers":["stun.example.test:3478"]}})
}

#[test]
fn settings_use_registered_and_active_chat_services_only() {
    let state = State::default();
    let registered = json!({"iceServers":[{"urls":["stun:registered.example:3479"]}]});
    state
        .authority
        .receive(&json!({"type":"registered","p2pDiscovery":registered}))
        .unwrap();
    let mut expected = Servers::parse(&registered);
    assert_eq!(state.discovery_servers().unwrap(), Some(expected.clone()));
    for (id, expires, assistance) in [("expired", 1_u64, ""), ("assistance", u64::MAX, "help")] {
        state
            .authority
            .receive(&json!({
                "type":"peer-open","sessionId":id,"expiresAt":expires,"assistanceId":assistance,
                "iceServers":[{"urls":["stun:ignored.example:3478"]}]
            }))
            .unwrap();
    }
    let mut client = ClientSession::new(state.client_authority.clone(), "viewer".into());
    let paired = json!({"type":"paired","sessionId":"ice-only","expiresAt":u64::MAX,
        "iceServers":[{"urls":["stun:paired.example:3480","turn:ignored.example:3478"]}]});
    client.receive(&paired).unwrap();
    expected.extend(&Servers::parse(&paired));
    assert_eq!(state.discovery_servers().unwrap(), Some(expected));
    assert!(state.client_authority.native_config("ice-only").is_err());
    assert!(state
        .client_authority
        .require_owner("ice-only", "viewer")
        .is_err());
    drop(client);
    assert_eq!(
        state.discovery_servers().unwrap(),
        Some(Servers::parse(&registered))
    );
    state
        .authority
        .receive(&json!({"type":"registered"}))
        .unwrap();
    assert!(state.discovery_servers().unwrap().is_none());
    state
        .authority
        .receive(&traversal_frame("peer-open"))
        .unwrap();
    assert!(state.discovery_servers().unwrap().is_some());
    assert!(
        state
            .authority
            .native_config("remote-session")
            .unwrap()
            .config
            .desktop
    );
    state.authority.remove("remote-session").unwrap();
    assert!(state.discovery_servers().unwrap().is_none());
}

#[test]
fn old_signaling_fields_cannot_grant_a_path_or_a_discovery_target() {
    let state = State::default();
    let mut client = ClientSession::new(state.client_authority.clone(), "viewer".into());
    let mut frame = json!({"type":"paired", "sessionId":"legacy","expiresAt":u64::MAX,
        "tcpPunch":{"servers":[{"host":"legacy.example","port":3478}]}});
    client.receive(&frame).unwrap();
    frame["type"] = json!("peer-open");
    state.authority.receive(&frame).unwrap();
    assert!(state.discovery_servers().unwrap().is_none());
    assert!(state.authority.native_config("legacy").is_err());
    assert!(state
        .client_authority
        .require_owner("legacy", "viewer")
        .is_err());
    client
        .receive(&json!({"type":"relay","sessionId":"legacy","payload":"aabb"}))
        .unwrap();
}

#[test]
fn host_and_viewer_have_independent_grants_and_assistance_ignores_agent_hub_preferences() {
    let state = State::default();
    let mut frame = traversal_frame("paired");
    frame["assistanceId"] = json!("help");
    let mut client = ClientSession::new(state.client_authority.clone(), "viewer".into());
    client.receive(&frame).unwrap();
    state
        .authority
        .receive(&traversal_frame("peer-open"))
        .unwrap();
    state.authority.clear().unwrap();
    assert!(state.authority.native_config("remote-session").is_err());
    assert!(state.discovery_servers().unwrap().is_none());
    assert!(
        !state
            .client_authority
            .native_config("remote-session")
            .unwrap()
            .agent_hub
    );
    assert!(client
        .receive(&json!({"type":"peer-close","sessionId":"unrelated"}))
        .is_err());
    state
        .client_authority
        .require_owner("remote-session", "viewer")
        .unwrap();
    client
        .receive(&json!({"type":"peer-close","sessionId":"remote-session"}))
        .unwrap();
    assert!(state
        .client_authority
        .native_config("remote-session")
        .is_err());
}

#[test]
fn hosted_native_configuration_remains_owned_after_resume_and_revocation() {
    let state = State::default();
    let mut frame = traversal_frame("paired");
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
    assert!(client.receive(&frame).is_err());
    client
        .receive(&json!({"type":"peer-close","sessionId":"remote-session"}))
        .unwrap();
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
