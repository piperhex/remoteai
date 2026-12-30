//! One short-lived pinned certificate per account session. The token never travels before TLS.
use super::{Mode, Policy, Route};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{io, net::SocketAddr, sync::Arc};
use subtle::ConstantTimeEq;
use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt},
    net::TcpStream,
};
use tokio_rustls::{
    rustls::{self, pki_types::PrivatePkcs8KeyDer, ServerConfig},
    server::TlsStream,
    TlsAcceptor,
};

const VERSION: u8 = 1;
const MAX_CONTROL: usize = 16 * 1024;
pub(super) const MAX_FRAME: usize = 8 * 1024 * 1024;
pub(super) type Socket = TlsStream<TcpStream>;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Offer {
    version: u8,
    platform: crate::remote_desktop::displays::HostPlatform,
    cursor_shape: bool,
    policy: Policy,
    token: String,
    cert_sha256: String,
    usb_port: Option<u16>,
    lan: Vec<SocketAddr>,
    expires_at: u64,
}

#[derive(Clone)]
pub(super) struct Identity {
    acceptor: TlsAcceptor,
    token: [u8; 32],
    pin: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Hello {
    version: u8,
    token: String,
    pub client_id: String,
    pub mode: Mode,
    pub hevc: bool,
    pub avc: bool,
    // Old receivers understand position records only. Never send them a shape record.
    #[serde(default)]
    pub cursor_shape: bool,
}

pub(super) struct Connection {
    pub socket: Socket,
    pub hello: Hello,
    pub route: Route,
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub(super) enum Control {
    Ack {
        received: u64,
        decoded: u64,
        #[serde(default)]
        hz: Option<f32>,
        #[serde(default, rename = "decodeMs")]
        decode_ms: Option<f64>,
    },
    Input {
        events: Vec<crate::remote_desktop::DesktopInput>,
    },
    Keyframe,
    Pause,
    Bye,
}

impl Identity {
    pub(super) fn new() -> io::Result<Self> {
        let cert = rcgen::generate_simple_self_signed(vec!["tablet.remoteai.invalid".into()])
            .map_err(io::Error::other)?;
        let der = cert.cert.der().clone();
        let pin = URL_SAFE_NO_PAD.encode(Sha256::digest(&der));
        let key = PrivatePkcs8KeyDer::from(cert.key_pair.serialize_der());
        let provider = rustls::crypto::ring::default_provider();
        let mut config = ServerConfig::builder_with_provider(Arc::new(provider))
            .with_protocol_versions(&[&rustls::version::TLS13, &rustls::version::TLS12])
            .map_err(io::Error::other)?
            .with_no_client_auth()
            .with_single_cert(vec![der], key.into())
            .map_err(io::Error::other)?;
        config.send_tls13_tickets = 0;
        Ok(Self {
            acceptor: TlsAcceptor::from(Arc::new(config)),
            token: rand::random(),
            pin,
        })
    }

    pub(super) fn offer(
        &self,
        policy: Policy,
        usb_port: Option<u16>,
        lan: Vec<SocketAddr>,
        expires_at: u64,
    ) -> Offer {
        Offer {
            version: VERSION,
            #[cfg(windows)]
            platform: crate::remote_desktop::displays::HostPlatform::Windows,
            #[cfg(target_os = "macos")]
            platform: crate::remote_desktop::displays::HostPlatform::Macos,
            cursor_shape: cfg!(windows),
            policy,
            token: URL_SAFE_NO_PAD.encode(self.token),
            cert_sha256: self.pin.clone(),
            usb_port,
            lan,
            expires_at,
        }
    }

    fn accepts(&self, hello: &Hello) -> bool {
        let Ok(candidate) = URL_SAFE_NO_PAD.decode(hello.token.as_bytes()) else {
            return false;
        };
        hello.version == VERSION
            && hello.client_id.len() == 43
            && URL_SAFE_NO_PAD
                .decode(hello.client_id.as_bytes())
                .is_ok_and(|v| v.len() == 32)
            && (hello.hevc || hello.avc)
            && hello.mode.validate().is_ok()
            && bool::from(self.token.as_slice().ct_eq(&candidate))
    }

    pub(super) async fn authenticate(
        &self,
        tcp: TcpStream,
        route: Route,
    ) -> io::Result<Connection> {
        tcp.set_nodelay(true)?;
        let mut socket = self.acceptor.accept(tcp).await?;
        let hello: Hello = read_json(&mut socket).await?;
        if !self.accepts(&hello) {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        Ok(Connection {
            socket,
            hello,
            route,
        })
    }
}

pub(super) async fn read_json<T: DeserializeOwned>(
    input: &mut (impl AsyncRead + Unpin),
) -> io::Result<T> {
    let size = input.read_u32().await? as usize;
    if !(1..=MAX_CONTROL).contains(&size) {
        return Err(io::ErrorKind::InvalidData.into());
    }
    let mut buffer = vec![0; size];
    input.read_exact(&mut buffer).await?;
    serde_json::from_slice(&buffer).map_err(io::Error::other)
}

pub(super) async fn send_json(
    output: &mut (impl AsyncWrite + Unpin),
    value: impl Serialize,
) -> io::Result<()> {
    let bytes = serde_json::to_vec(&value)?;
    output.write_u32(bytes.len() as u32).await?;
    output.write_all(&bytes).await?;
    output.flush().await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn offer_is_ephemeral_and_rejects_legacy_or_invalid_clients() {
        let a = Identity::new().unwrap();
        let b = Identity::new().unwrap();
        assert_ne!(a.pin, b.pin);
        let mut hello = Hello {
            version: VERSION,
            token: URL_SAFE_NO_PAD.encode(a.token),
            client_id: URL_SAFE_NO_PAD.encode([0u8; 32]),
            mode: Mode {
                width: 3200,
                height: 2136,
                fps: 144,
            },
            hevc: true,
            avc: false,
            cursor_shape: false,
        };
        assert!(a.accepts(&hello));
        assert!(!b.accepts(&hello));
        hello.version = 2;
        assert!(!a.accepts(&hello));
        hello.version = VERSION;
        hello.hevc = false;
        assert!(!a.accepts(&hello));
        hello.avc = true;
        hello.mode.width = 321;
        assert!(!a.accepts(&hello));
    }

    #[tokio::test]
    async fn rejects_oversized_lengths_before_allocating_or_reading() {
        let mut bytes: &[u8] = &[255, 255, 255, 255];
        assert!(read_json::<Control>(&mut bytes).await.is_err());
    }

    #[test]
    fn decoder_timing_is_optional_and_acknowledgements_remain_strict() {
        let mut message = serde_json::json!({"type":"ack","received":5,"decoded":4});
        let ack = serde_json::from_value::<Control>(message.clone()).unwrap();
        assert!(matches!(
            ack,
            Control::Ack {
                decode_ms: None,
                ..
            }
        ));
        message["decodeMs"] = serde_json::json!(11.75);
        let ack = serde_json::from_value::<Control>(message.clone()).unwrap();
        assert!(matches!(ack, Control::Ack { decode_ms: Some(ms), .. } if ms == 11.75));
        message["other"] = serde_json::json!(0);
        assert!(serde_json::from_value::<Control>(message).is_err());
    }

    #[test]
    fn cursor_images_require_explicit_support_on_both_peers() {
        let host = Identity::new().unwrap();
        let offer = host.offer(Policy::Usb, Some(40000), vec![], 123);
        let json = serde_json::to_value(&offer).unwrap();
        assert_eq!(json["cursorShape"], cfg!(windows));
        assert_eq!(
            json["platform"],
            if cfg!(windows) { "windows" } else { "macos" }
        );
        let mut body = serde_json::json!({
            "version": 1, "token": offer.token, "clientId": URL_SAFE_NO_PAD.encode([0u8; 32]),
            "mode": {"width":3200,"height":2136,"fps":144}, "hevc":true,"avc":false
        });
        let old: Hello = serde_json::from_value(body.clone()).unwrap();
        assert!(host.accepts(&old) && !old.cursor_shape);
        body["cursorShape"] = serde_json::json!(true);
        let current: Hello = serde_json::from_value(body.clone()).unwrap();
        assert!(host.accepts(&current) && current.cursor_shape);
        body["cursorShape"] = serde_json::json!(1);
        assert!(serde_json::from_value::<Hello>(body).is_err());
    }
}
