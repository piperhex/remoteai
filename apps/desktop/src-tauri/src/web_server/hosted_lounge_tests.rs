use super::*;
use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde_json::json;

#[test]
fn fixed_endpoints_reject_url_and_role_overrides() {
    assert_eq!(
        wire::endpoint_url("https://cloud.test/api", Endpoint::Messages).unwrap(),
        "wss://cloud.test/api/lounge/socket"
    );
    assert_eq!(
        wire::endpoint_url("http://cloud.test", Endpoint::Transfers).unwrap(),
        "ws://cloud.test/device-chat"
    );
    for base in [
        "file:///tmp",
        "https://user:pass@cloud.test",
        "https://cloud.test?url=x",
        "https://cloud.test#x",
    ] {
        assert!(wire::endpoint_url(base, Endpoint::Messages).is_err());
    }
    assert!(serde_json::from_value::<Open>(
        json!({"identity":{"baseUrl":"https://cloud.test","userId":"a"},
        "endpoint":"messages", "url":"https://other.test"})
    )
    .is_err());
    assert!(!supports_open("gui_remote_open"));
    assert!(!supports_invoke("cloud_request"));
    assert!(wire::outgoing(
        r#"{"type":"authenticate","role":"desktop"}"#,
        Endpoint::Transfers
    )
    .is_err());
    assert!(wire::outgoing(r#"{"type":"host-register"}"#, Endpoint::Transfers).is_err());
    let auth = wire::outgoing(
        r#"{"type":"authenticate","role":"lounge","tcpPunch":true,"binaryRelay":true,"fileBulkV1":true}"#,
        Endpoint::Transfers,
    )
    .unwrap();
    assert_eq!(auth["binaryRelay"], false);
    assert_eq!(auth["fileBulkV1"], false);
    assert!(auth.get("tcpPunch").is_none());
}

fn chunk(offset: usize, total: usize, bytes: &[u8]) -> wire::Chunk {
    wire::Chunk {
        offset,
        total,
        data: STANDARD.encode(bytes),
    }
}

#[test]
fn ordered_chunks_support_full_sized_frames_without_cross_message_reuse() {
    let text = "x".repeat(wire::FRAME_BYTES);
    let mut assembly = wire::Assembly::default();
    for (index, bytes) in text.as_bytes().chunks(wire::CHUNK_BYTES).enumerate() {
        let result = assembly
            .push(chunk(index * wire::CHUNK_BYTES, text.len(), bytes))
            .unwrap();
        if (index + 1) * wire::CHUNK_BYTES == text.len() {
            assert_eq!(result.as_deref(), Some(text.as_str()));
        } else {
            assert!(result.is_none());
        }
    }
    assert_eq!(
        assembly.push(chunk(0, 2, b"{}")).unwrap().as_deref(),
        Some("{}")
    );
}

#[test]
fn malformed_chunks_are_rejected_before_unbounded_allocation() {
    for invalid in [
        chunk(0, wire::FRAME_BYTES + 1, b"x"),
        chunk(1, 2, b"x"),
        chunk(0, 1, b"xx"),
        chunk(0, 1, &[255]),
        chunk(0, 1, b""),
        chunk(0, wire::FRAME_BYTES, &vec![0; wire::CHUNK_BYTES + 1]),
    ] {
        assert!(wire::Assembly::default().push(invalid).is_err());
    }
    let mut assembly = wire::Assembly::default();
    assert!(assembly.push(chunk(0, 2, b"x")).unwrap().is_none());
    assert!(assembly.push(chunk(0, 2, b"x")).is_err());
    assert!(assembly.push(chunk(1, 3, b"x")).is_err());
}
