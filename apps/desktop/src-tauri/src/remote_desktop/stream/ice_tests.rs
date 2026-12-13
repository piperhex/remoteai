use super::{connect, fixture, peer, SignalRequest};
use async_trait::async_trait;
use std::{
    net::SocketAddr,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::Duration,
};
use tokio::net::UdpSocket;
use webrtc::{
    ice::{
        udp_mux::{UDPMux, UDPMuxDefault, UDPMuxParams},
        udp_network::UDPNetwork,
    },
    util::{Conn, Result},
};

/// Leave one outgoing connectivity check pending while the socket still answers incoming probes.
struct StalledProbe {
    socket: UdpSocket,
    stalled: Arc<AtomicBool>,
}

#[async_trait]
impl Conn for StalledProbe {
    async fn send_to(&self, data: &[u8], target: SocketAddr) -> Result<usize> {
        const BINDING_REQUEST: [u8; 2] = 0x0001_u16.to_be_bytes();
        if data.starts_with(&BINDING_REQUEST) && !self.stalled.swap(true, Ordering::SeqCst) {
            return std::future::pending().await;
        }
        Conn::send_to(&self.socket, data, target).await
    }

    async fn recv_from(&self, data: &mut [u8]) -> Result<(usize, SocketAddr)> {
        Conn::recv_from(&self.socket, data).await
    }

    async fn connect(&self, addr: SocketAddr) -> Result<()> {
        Conn::connect(&self.socket, addr).await
    }

    async fn send(&self, data: &[u8]) -> Result<usize> {
        Conn::send(&self.socket, data).await
    }

    async fn recv(&self, data: &mut [u8]) -> Result<usize> {
        Conn::recv(&self.socket, data).await
    }

    fn local_addr(&self) -> Result<SocketAddr> {
        Conn::local_addr(&self.socket)
    }

    fn remote_addr(&self) -> Option<SocketAddr> {
        Conn::remote_addr(&self.socket)
    }

    async fn close(&self) -> Result<()> {
        Conn::close(&self.socket).await
    }

    fn as_any(&self) -> &(dyn std::any::Any + Send + Sync) {
        self
    }
}

#[tokio::test]
async fn stalled_stun_write_does_not_prevent_desktop_channel_opening() {
    let stalled = Arc::new(AtomicBool::default());
    let mux = UDPMuxDefault::new(UDPMuxParams::new(StalledProbe {
        socket: UdpSocket::bind("127.0.0.1:0").await.unwrap(),
        stalled: Arc::clone(&stalled),
    }));
    let network = UDPNetwork::Muxed(mux.clone());
    let host = Arc::new(peer::create_isolated(vec![], false, network).await.unwrap());
    let result = tokio::time::timeout(Duration::from_secs(5), connect(&host)).await;
    assert!(
        stalled.load(Ordering::SeqCst),
        "the stalled probe was not exercised"
    );
    let (client, _channel) = result.expect("a blocked probe stalled desktop negotiation");
    assert!(host.direct().await);
    client.close().await;
    host.close().await;
    mux.close().await.unwrap();
}

#[tokio::test]
async fn status_reflects_trickled_candidates_before_the_first_frame() {
    let stream = fixture(false).await;
    let host = Arc::clone(&stream.peer.borrow());
    host.ice.lock().await.state = "connecting".into();
    let before = stream.status().await;
    assert_eq!(before.ice.remote_candidates, 0);
    stream
        .signal(SignalRequest {
            id: stream.id.clone(),
            answer: None,
            candidates: vec![serde_json::json!({"candidate": "invalid"})],
            direct_upgrade: None,
            relay_standby: None,
        })
        .await
        .unwrap();
    let after = stream.status().await;
    assert_eq!(after.ice.state, "connecting");
    assert_eq!(after.ice.remote_candidates, 1);
    assert_eq!(after.ice.rejected_candidates, 1);
    stream.close().await;
    assert!(stream.status().await.closed);
}
