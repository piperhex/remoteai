//! Batch the recipient envelopes on the mobile codec worker. The wire format
//! is shared with lounge/imagePreviewCipher.ts. No connection state is needed.
use base64::{engine::general_purpose::STANDARD, Engine};
use chacha20poly1305::{
    aead::{Aead, Payload},
    KeyInit, XChaCha20Poly1305,
};
use hkdf::Hkdf;
use serde::Deserialize;
use serde_json::{Map, Value};
use sha2::Sha256;
use x25519_dalek::{PublicKey, StaticSecret};
use zeroize::Zeroizing;

use crate::{Error, Result};

const MAX_TARGETS: usize = 64;
const MAX_AAD: usize = 4096;

#[derive(Deserialize)]
pub(super) struct Request {
    secret: String,
    root: String,
    nonce: String,
    aad: String,
    targets: Vec<String>,
}

fn decode<const N: usize>(encoded: &str) -> Result<Zeroizing<[u8; N]>> {
    let mut bytes = Zeroizing::new([0; N]);
    if STANDARD
        .decode_slice(encoded, bytes.as_mut())
        .map_err(|_| Error::Invalid)?
        != N
    {
        return Err(Error::Invalid);
    }
    Ok(bytes)
}

pub(super) fn seal(request: Request) -> Result<Value> {
    let secret = Zeroizing::new(request.secret);
    let root = Zeroizing::new(request.root);
    if request.targets.len() > MAX_TARGETS || request.targets.is_empty() {
        return Err(Error::Invalid);
    }
    let aad = STANDARD.decode(request.aad).map_err(|_| Error::Invalid)?;
    if aad.is_empty() || aad.len() > MAX_AAD {
        return Err(Error::Invalid);
    }
    let secret = StaticSecret::from(*decode::<32>(&secret)?);
    let sender = hex::encode(PublicKey::from(&secret).as_bytes());
    let root = decode::<32>(&root)?;
    let nonce = decode::<24>(&request.nonce)?;
    let mut boxes = Map::new();
    for target in request.targets {
        if target == sender || boxes.contains_key(&target) {
            continue;
        }
        let mut peer = [0; 32];
        if target.len() != 64
            || target.as_bytes().iter().any(u8::is_ascii_uppercase)
            || hex::decode_to_slice(&target, &mut peer).is_err()
        {
            continue;
        }
        let shared = secret.diffie_hellman(&PublicKey::from(peer));
        if !shared.was_contributory() {
            continue;
        }
        let mut key = Zeroizing::new([0; 32]);
        Hkdf::<Sha256>::new(Some(b"lounge-image-box-v1"), shared.as_bytes())
            .expand(format!("{sender}:{target}").as_bytes(), key.as_mut())
            .map_err(|_| Error::Invalid)?;
        let cipher = XChaCha20Poly1305::new((&*key).into());
        let sealed = cipher
            .encrypt(
                (&*nonce).into(),
                Payload {
                    msg: root.as_ref(),
                    aad: &aad,
                },
            )
            .map_err(|_| Error::Invalid)?;
        boxes.insert(target, Value::String(STANDARD.encode(sealed)));
    }
    Ok(Value::Object(boxes))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const PEER: &str = "5dfedd3b6bd47f6fa28ee15d969d5bb0ea53774d488bdaf9df1c6e0124b3ef22";
    const SENDER: &str = "13be4feaeaf204c7fd3358fc9c00721881d174278128227ec674f37f7fe97b6d";

    fn request() -> Value {
        json!({
            "secret": STANDARD.encode([7; 32]), "root": STANDARD.encode([8; 32]),
            "nonce": STANDARD.encode([9; 24]), "aad": STANDARD.encode("test-binding"),
            "targets": [PEER, PEER, SENDER, "bad", PEER.to_uppercase(), "0".repeat(64)],
        })
    }

    fn run(request: Value) -> Value {
        let message = json!({ "operation": "image-preview", "request": request });
        serde_json::from_str(&crate::ffi::call(&message.to_string())).unwrap()
    }

    #[test]
    fn matches_the_js_envelope_and_skips_bad_peers() {
        // Fixture produced by the shared noble implementation.
        let sealed = "B/DXIW9A3kOJ56ky56n1Fpe/BoWErlbb2tos8eoMv7SEG4PX60w7btpgattNSzQ6";
        assert_eq!(run(request()), json!({ "data": { (PEER): sealed } }));
    }

    #[test]
    fn supports_a_full_room_and_rejects_overflow_or_invalid_inputs() {
        let peers: Vec<_> = (10..74)
            .map(|n| hex::encode(PublicKey::from(&StaticSecret::from([n; 32])).as_bytes()))
            .collect();
        let mut full = request();
        full["targets"] = json!(peers);
        let reply = run(full);
        assert_eq!(reply["data"].as_object().unwrap().len(), MAX_TARGETS);
        for peer in peers {
            assert_eq!(reply["data"][peer].as_str().unwrap().len(), 64);
        }
        for (field, value) in [
            ("targets", json!(vec![PEER; MAX_TARGETS + 1])),
            ("targets", json!([])),
            ("aad", json!(STANDARD.encode(vec![1; MAX_AAD + 1]))),
            ("nonce", json!(STANDARD.encode([2; 23]))),
            ("root", json!(STANDARD.encode([3; 33]))),
            ("secret", json!("invalid")),
        ] {
            let mut input = request();
            input[field] = value;
            let reply = run(input);
            assert!(reply.get("error").is_some() && reply.get("data").is_none());
        }
    }
}
