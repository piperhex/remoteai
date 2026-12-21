//! A settings lookup owns short-lived sockets. No chat data or session keys are sent.
use super::{Mapping, Probe, Protocol};
use std::{
    net::{IpAddr, SocketAddr},
    time::Duration,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpSocket, TcpStream, UdpSocket},
    time::timeout,
};
use webrtc::stun::{
    agent::TransactionId,
    attributes::ATTR_XORMAPPED_ADDRESS,
    message::{Getter, Message, BINDING_REQUEST, BINDING_SUCCESS, MESSAGE_HEADER_SIZE},
    xoraddr::XorMappedAddress,
};

const PACKET_LIMIT: usize = 1200;
const UDP_RETRY: Duration = Duration::from_millis(450);
const PROBE_TIMEOUT: Duration = Duration::from_millis(1500);

fn request() -> Option<Message> {
    let mut request = Message::new();
    request
        .build(&[Box::new(BINDING_REQUEST), Box::new(TransactionId::new())])
        .ok()?;
    Some(request)
}

pub(super) async fn observe(probe: Probe) -> Option<Mapping> {
    let exchange = async {
        match probe.protocol {
            Protocol::Tcp => tcp(probe).await,
            Protocol::Udp => udp(probe, &request()?).await,
            Protocol::All => None,
        }
    };
    let (ip, source) = timeout(PROBE_TIMEOUT, exchange).await.ok()??;
    Some(Mapping {
        ip,
        source,
        protocol: probe.protocol,
    })
}

async fn udp(probe: Probe, request: &Message) -> Option<(IpAddr, IpAddr)> {
    let socket = UdpSocket::bind((probe.source, 0)).await.ok()?;
    // A connected socket only accepts replies from the exact queried server and port.
    socket.connect(probe.server).await.ok()?;
    let source = socket.local_addr().ok()?.ip().to_canonical();
    let mut bytes = [0; PACKET_LIMIT + 1];
    for _ in 0..2 {
        socket.send(&request.raw).await.ok()?;
        if let Ok(Ok(n)) = timeout(UDP_RETRY, socket.recv(&mut bytes)).await {
            if let Some(mapped) = mapped_address(&bytes[..n], request) {
                return Some((mapped.ip(), source));
            }
        }
    }
    None
}

async fn tcp(probe: Probe) -> Option<(IpAddr, IpAddr)> {
    let socket = if probe.server.is_ipv4() {
        TcpSocket::new_v4()
    } else {
        TcpSocket::new_v6()
    }
    .ok()?;
    socket.bind(SocketAddr::new(probe.source, 0)).ok()?;
    let mut stream = socket.connect(probe.server).await.ok()?;
    let source = stream.local_addr().ok()?.ip().to_canonical();
    Some((tcp_binding(&mut stream).await?.ip(), source))
}

/// Use the same validated response format on the listener's port during actual hole punching.
pub(crate) async fn tcp_binding(stream: &mut TcpStream) -> Option<SocketAddr> {
    let request = request()?;
    stream.write_all(&request.raw).await.ok()?;
    let mut bytes = [0; PACKET_LIMIT];
    stream
        .read_exact(&mut bytes[..MESSAGE_HEADER_SIZE])
        .await
        .ok()?;
    let len = packet_length(&bytes)?;
    stream
        .read_exact(&mut bytes[MESSAGE_HEADER_SIZE..len])
        .await
        .ok()?;
    mapped_address(&bytes[..len], &request)
}

fn packet_length(bytes: &[u8]) -> Option<usize> {
    let length =
        u16::from_be_bytes([*bytes.get(2)?, *bytes.get(3)?]) as usize + MESSAGE_HEADER_SIZE;
    (length <= PACKET_LIMIT && length.is_multiple_of(4)).then_some(length)
}

fn mapped_address(bytes: &[u8], request: &Message) -> Option<SocketAddr> {
    if packet_length(bytes)? != bytes.len() {
        return None;
    }
    let mut response = Message::new();
    response.raw = bytes.to_owned();
    response.decode().ok()?;
    if response.typ != BINDING_SUCCESS || response.transaction_id != request.transaction_id {
        return None;
    }
    let value = response.get(ATTR_XORMAPPED_ADDRESS).ok()?;
    if !matches!((value.get(1), value.len()), (Some(1), 8) | (Some(2), 20)) {
        return None;
    }
    let mut mapped = XorMappedAddress::default();
    mapped.get_from(&response).ok()?;
    let ip = mapped.ip.to_canonical();
    (mapped.port != 0 && super::usable(ip)).then_some(SocketAddr::new(ip, mapped.port))
}
