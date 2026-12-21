//! Share host sockets within one ICE gathering round. Packet metadata keeps
//! each candidate on its own interface, including on multi-homed VPN hosts.
use async_trait::async_trait;
use quinn_udp::{RecvMeta, Transmit, UdpSocketState};
use socket2::{Domain, Protocol, Socket, Type};
use std::{
    collections::{HashMap, HashSet},
    io::{self, IoSliceMut},
    net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr},
    sync::Arc,
};
use tokio::{
    io::Interest,
    net::UdpSocket,
    sync::{mpsc, Mutex},
    task::JoinHandle,
};
use webrtc::{
    api::setting_engine::SettingEngine,
    ice::udp_network::{EphemeralUDP, HostSockets, UDPNetwork},
    util::{Conn, Error, Result},
};

// Match webrtc-ice's receive MTU. Bound the queues even before ICE starts reading.
const ICE_MTU: usize = 8192;
const QUEUE_PACKETS: usize = 64;
type Datagram = (Box<[u8]>, SocketAddr);
type Destinations = HashMap<IpAddr, mpsc::Sender<Datagram>>;

/// Keep normal server-reflexive and relay allocation alongside shared host ports.
pub(crate) fn settings() -> SettingEngine {
    filtered_settings(Vec::new())
}

pub(super) fn chat_settings(filter: super::model::RtcFilter) -> SettingEngine {
    use super::model::IpFamily;
    use webrtc::ice::network_type::NetworkType;

    let mut settings = filtered_settings(filter.excluded);
    // Network types gate both interface enumeration and STUN sockets, even after an adapter change.
    match filter.family {
        IpFamily::All => {}
        IpFamily::Ipv4 => settings.set_network_types(vec![NetworkType::Udp4]),
        IpFamily::Ipv6 => settings.set_network_types(vec![NetworkType::Udp6]),
    }
    settings
}

pub(super) fn filtered_settings(excluded: Vec<IpAddr>) -> SettingEngine {
    let mut settings = SettingEngine::default();
    let udp = EphemeralUDP::default()
        .with_host_sockets(bind_hosts)
        .with_excluded_ips(excluded.into_iter().collect());
    settings.set_udp_network(UDPNetwork::Ephemeral(udp));
    settings
}

fn bind_hosts(ips: &HashSet<IpAddr>) -> HostSockets {
    let mut hosts = HostSockets::new();
    for wildcard in [
        IpAddr::V4(Ipv4Addr::UNSPECIFIED),
        IpAddr::V6(Ipv6Addr::UNSPECIFIED),
    ] {
        let addresses: Vec<_> = ips
            .iter()
            .copied()
            .filter(|ip| ip.is_ipv4() == wildcard.is_ipv4() && shareable(*ip))
            .collect();
        if addresses.len() < 2 {
            continue;
        }
        // Returning no entries for a family makes ICE bind each address as usual.
        match bind_family(wildcard, addresses) {
            Ok(sockets) => hosts.extend(sockets),
            Err(error) => eprintln!("RTC shared UDP unavailable: {}", error.kind()),
        }
    }
    hosts
}

// Link-local addresses can be tentative on Windows or need an IPv6 scope ID.
// Let the original address-specific bind check them before advertising them.
fn shareable(ip: IpAddr) -> bool {
    if ip.is_loopback() || ip.is_unspecified() || ip.is_multicast() {
        return false;
    }
    match ip {
        IpAddr::V4(ip) => !ip.is_link_local() && !ip.is_broadcast(),
        IpAddr::V6(ip) => !ip.is_unicast_link_local(),
    }
}

fn bind_family(wildcard: IpAddr, addresses: Vec<IpAddr>) -> io::Result<HostSockets> {
    let socket = Arc::new(PacketSocket::bind(SocketAddr::new(wildcard, 0))?);
    let port = socket.udp.local_addr()?.port();
    let mut destinations = Destinations::new();
    let mut receivers = Vec::with_capacity(addresses.len());
    for ip in addresses {
        let (sender, receiver) = mpsc::channel(QUEUE_PACKETS);
        destinations.insert(ip, sender);
        receivers.push((ip, receiver));
    }
    let reader = tokio::spawn(socket.clone().receive(destinations));
    let binding = Arc::new(Binding { socket, reader });
    let mut hosts = HostSockets::new();
    for (ip, receiver) in receivers {
        hosts.insert(
            ip,
            Arc::new(Host {
                local: SocketAddr::new(ip, port),
                binding: Mutex::new(Some(binding.clone())),
                incoming: Mutex::new(receiver),
            }),
        );
    }
    Ok(hosts)
}

struct PacketSocket {
    udp: UdpSocket,
    state: UdpSocketState,
}

impl PacketSocket {
    fn bind(address: SocketAddr) -> io::Result<Self> {
        let socket = Socket::new(
            Domain::for_address(address),
            Type::DGRAM,
            Some(Protocol::UDP),
        )?;
        if address.is_ipv6() {
            socket.set_only_v6(true)?;
        }
        socket.bind(&address.into())?;
        let state = UdpSocketState::new((&socket).into())?;
        let udp = UdpSocket::from_std(socket.into())?;
        Ok(Self { udp, state })
    }

    async fn receive(self: Arc<Self>, destinations: Destinations) {
        // A single read may contain several datagrams on systems with UDP GRO.
        let mut buffer = vec![0; u16::MAX as usize];
        loop {
            let meta = match self.read(&mut buffer).await {
                Ok(meta) => meta,
                Err(e)
                    if matches!(
                        e.kind(),
                        io::ErrorKind::ConnectionReset
                            | io::ErrorKind::ConnectionRefused
                            | io::ErrorKind::Interrupted
                    ) =>
                {
                    continue
                }
                Err(error) => {
                    eprintln!("RTC shared UDP read failed: {}", error.kind());
                    return;
                }
            };
            let Some(sender) = meta.dst_ip.and_then(|ip| destinations.get(&ip)) else {
                continue;
            };
            for data in buffer[..meta.len].chunks(meta.stride.max(1)) {
                // Slow or closed candidates must never stall the rest of the family.
                if data.len() <= ICE_MTU {
                    if let Ok(permit) = sender.try_reserve() {
                        permit.send((data.into(), meta.addr));
                    }
                }
            }
        }
    }

    async fn read(&self, buf: &mut [u8]) -> io::Result<RecvMeta> {
        self.udp
            .async_io(Interest::READABLE, || {
                let mut meta = [RecvMeta::default()];
                self.state
                    .recv((&self.udp).into(), &mut [IoSliceMut::new(buf)], &mut meta)?;
                Ok(meta[0])
            })
            .await
    }
}

struct Binding {
    socket: Arc<PacketSocket>,
    reader: JoinHandle<()>,
}

impl Drop for Binding {
    fn drop(&mut self) {
        // The reader holds the socket but never keeps the binding alive.
        self.reader.abort();
    }
}

struct Host {
    local: SocketAddr,
    binding: Mutex<Option<Arc<Binding>>>,
    incoming: Mutex<mpsc::Receiver<Datagram>>,
}

#[async_trait]
impl Conn for Host {
    async fn recv_from(&self, buf: &mut [u8]) -> Result<(usize, SocketAddr)> {
        let (data, source) = self
            .incoming
            .lock()
            .await
            .recv()
            .await
            .ok_or(Error::ErrUseClosedNetworkConn)?;
        let n = data.len().min(buf.len());
        buf[..n].copy_from_slice(&data[..n]);
        Ok((n, source))
    }

    async fn send_to(&self, data: &[u8], target: SocketAddr) -> Result<usize> {
        let binding = self
            .binding
            .lock()
            .await
            .clone()
            .ok_or(Error::ErrUseClosedNetworkConn)?;
        let socket = &binding.socket;
        let packet = Transmit {
            destination: target,
            src_ip: Some(self.local.ip()),
            ecn: None,
            segment_size: None,
            contents: data,
        };
        socket
            .udp
            .async_io(Interest::WRITABLE, || {
                socket.state.try_send((&socket.udp).into(), &packet)
            })
            .await?;
        Ok(data.len())
    }

    async fn close(&self) -> Result<()> {
        self.binding.lock().await.take();
        Ok(())
    }

    fn local_addr(&self) -> Result<SocketAddr> {
        Ok(self.local)
    }

    fn remote_addr(&self) -> Option<SocketAddr> {
        None
    }

    async fn connect(&self, _: SocketAddr) -> Result<()> {
        Err(io::Error::from(io::ErrorKind::Unsupported).into())
    }

    async fn send(&self, _: &[u8]) -> Result<usize> {
        Err(io::Error::from(io::ErrorKind::NotConnected).into())
    }

    async fn recv(&self, buf: &mut [u8]) -> Result<usize> {
        self.recv_from(buf).await.map(|(size, _)| size)
    }

    fn as_any(&self) -> &(dyn std::any::Any + Send + Sync) {
        self
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::time::{timeout, Duration};

    #[tokio::test]
    async fn shared_socket_routes_datagrams_to_the_addressed_host_and_replies_from_it() {
        for (wildcard, local, other) in [
            ("0.0.0.0", "127.0.0.1", "192.0.2.42"),
            ("::", "::1", "2001:db8::42"),
        ] {
            let local: IpAddr = local.parse().unwrap();
            let other: IpAddr = other.parse().unwrap();
            let client = match UdpSocket::bind(SocketAddr::new(local, 0)).await {
                Ok(socket) => socket,
                Err(_) if local.is_ipv6() => continue,
                Err(error) => panic!("{error}"),
            };
            let hosts = bind_family(wildcard.parse().unwrap(), vec![other, local]).unwrap();
            let target = hosts[&local].local_addr().unwrap();
            assert_eq!(target.port(), hosts[&other].local_addr().unwrap().port());
            timeout(Duration::from_secs(2), async {
                client.send_to(b"request", target).await.unwrap();
                let mut buf = [0; 16];
                let (n, from) = hosts[&local].recv_from(&mut buf).await.unwrap();
                assert_eq!(&buf[..n], b"request");
                assert_eq!(from, client.local_addr().unwrap());
                // A second candidate can retire without losing the selected one.
                hosts[&other].close().await.unwrap();
                assert!(hosts[&other].send_to(b"late", from).await.is_err());
                hosts[&local].send_to(b"reply", from).await.unwrap();
                let (n, source) = client.recv_from(&mut buf).await.unwrap();
                assert_eq!(&buf[..n], b"reply");
                assert_eq!(source, target);
                hosts[&local].close().await.unwrap();
            })
            .await
            .unwrap();
        }
    }
}
