use std::collections::{HashMap, HashSet};
use std::net::{IpAddr, SocketAddr};
use std::sync::Arc;
use util::Conn;

use super::udp_mux::UDPMux;
use super::Error;

/// Optional, agent-local host transports keyed by the actual interface address.
/// Missing addresses keep the original per-address bind.
pub type HostSockets = HashMap<IpAddr, Arc<dyn Conn + Send + Sync>>;
type BindHosts = fn(&HashSet<IpAddr>) -> HostSockets;

#[derive(Default, Clone)]
pub struct EphemeralUDP {
    port_min: u16,
    port_max: u16,
    bind_hosts: Option<BindHosts>,
    pub(crate) excluded_ips: Arc<HashSet<IpAddr>>,
}

impl EphemeralUDP {
    /// Apply exclusions to advertised addresses, independently for host and STUN candidates.
    #[must_use]
    pub fn with_excluded_ips(mut self, ips: HashSet<IpAddr>) -> Self {
        self.excluded_ips = Arc::new(ips);
        self
    }

    /// Use custom unfiltered host sockets without changing STUN or TURN gathering.
    /// Explicit port ranges always use the standard allocator.
    #[must_use]
    pub fn with_host_sockets(mut self, bind: BindHosts) -> Self {
        self.bind_hosts = Some(bind);
        self
    }

    pub(crate) fn host_sockets(&self, ips: &HashSet<IpAddr>) -> HostSockets {
        match self.bind_hosts {
            Some(bind) if self.port_min == 0 && self.port_max == 0 => bind(ips),
            _ => HostSockets::new(),
        }
    }

    pub fn new(port_min: u16, port_max: u16) -> Result<Self, Error> {
        let mut s = Self::default();
        s.set_ports(port_min, port_max)?;

        Ok(s)
    }

    pub fn port_min(&self) -> u16 {
        self.port_min
    }

    pub fn port_max(&self) -> u16 {
        self.port_max
    }

    pub fn set_ports(&mut self, port_min: u16, port_max: u16) -> Result<(), Error> {
        if port_max < port_min {
            return Err(Error::ErrPort);
        }

        self.port_min = port_min;
        self.port_max = port_max;

        Ok(())
    }
}

/// The address used to reach STUN is not the candidate it discovers. In filtered mode
/// use separate sockets so another adapter can still produce an allowed public mapping.
pub(crate) async fn stun_sources(
    server: SocketAddr,
    filtered: bool,
    net: &util::vnet::net::Net,
) -> Vec<SocketAddr> {
    let wildcard = if server.is_ipv4() {
        SocketAddr::from(([0; 4], 0))
    } else {
        SocketAddr::from(([0; 16], 0))
    };
    if !filtered || net.is_virtual() {
        return vec![wildcard];
    }
    let mut sources = Vec::new();
    if let Ok(route) = tokio::net::UdpSocket::bind(wildcard).await {
        if route.connect(server).await.is_ok() {
            if let Ok(local) = route.local_addr() {
                sources.push(SocketAddr::new(local.ip(), 0));
            }
        }
    }
    if !server.ip().is_loopback() {
        for interface in net.get_interfaces().await {
            for address in interface.addrs() {
                let ip = address.addr().to_canonical();
                let addr = SocketAddr::new(ip, 0);
                if ip.is_ipv4() == server.is_ipv4()
                    && !ip.is_loopback()
                    && !ip.is_unspecified()
                    && !ip.is_multicast()
                    && !sources.contains(&addr)
                    && !matches!(ip, IpAddr::V4(ip) if ip.is_link_local())
                    && !matches!(ip, IpAddr::V6(ip) if ip.is_unicast_link_local())
                {
                    sources.push(addr);
                }
            }
        }
    }
    sources
}

pub(crate) fn local_network(ip: IpAddr) -> bool {
    match ip.to_canonical() {
        IpAddr::V4(ip) => {
            ip.is_private()
                || ip.is_loopback()
                || ip.is_link_local()
                || (ip.octets()[0] == 100 && (64..=127).contains(&ip.octets()[1]))
        }
        IpAddr::V6(ip) => ip.is_unique_local() || ip.is_loopback() || ip.is_unicast_link_local(),
    }
}

/// Configuration for the underlying UDP network stack.
/// There are two ways to configure this Ephemeral and Muxed.
///
/// **Ephemeral mode**
///
/// In Ephemeral mode sockets are created and bound to random ports during ICE
/// gathering. The ports to use can be restricted by setting [`EphemeralUDP::port_min`] and
/// [`EphemeralUDP::port_max`] in which case only ports in this range will be used.
///
/// **Muxed**
///
/// In muxed mode a single UDP socket is used and all connections are muxed over this single socket.
///
#[derive(Clone)]
pub enum UDPNetwork {
    Ephemeral(EphemeralUDP),
    Muxed(Arc<dyn UDPMux + Send + Sync>),
}

impl Default for UDPNetwork {
    fn default() -> Self {
        Self::Ephemeral(Default::default())
    }
}

impl UDPNetwork {
    fn is_ephemeral(&self) -> bool {
        matches!(self, Self::Ephemeral(_))
    }

    fn is_muxed(&self) -> bool {
        matches!(self, Self::Muxed(_))
    }
}

#[cfg(test)]
mod test {
    use super::{EphemeralUDP, UDPNetwork};
    use crate::agent::{agent_config::AgentConfig, agent_vnet_test::*, Agent};
    use crate::candidate::CandidateType;
    use crate::mdns::MulticastDnsMode;
    use crate::network_type::NetworkType;
    use crate::url::{ProtoType, SchemeType, Url};
    use std::{sync::Arc, time::Duration};
    use util::{vnet::nat, Conn};

    #[tokio::test]
    async fn two_nats_exchange_data_with_only_server_reflexive_candidates() {
        let nat = nat::NatType {
            mapping_behavior: nat::EndpointDependencyType::EndpointIndependent,
            filtering_behavior: nat::EndpointDependencyType::EndpointAddrPortDependent,
            ..Default::default()
        };
        let v = build_vnet(nat, nat).await.unwrap();
        let config = |net, ip: &str| AgentConfig {
            net: Some(net),
            network_types: vec![NetworkType::Udp4],
            multicast_dns_mode: MulticastDnsMode::Disabled,
            udp_network: UDPNetwork::Ephemeral(
                EphemeralUDP::default().with_excluded_ips([ip.parse().unwrap()].into()),
            ),
            urls: vec![Url {
                scheme: SchemeType::Stun,
                host: VNET_STUN_SERVER_IP.to_owned(),
                port: VNET_STUN_SERVER_PORT,
                proto: ProtoType::Udp,
                ..Default::default()
            }],
            ..Default::default()
        };
        let a = Arc::new(
            Agent::new(config(v.net0.clone(), VNET_LOCAL_IPA))
                .await
                .unwrap(),
        );
        let b = Arc::new(
            Agent::new(config(v.net1.clone(), VNET_LOCAL_IPB))
                .await
                .unwrap(),
        );
        tokio::time::timeout(Duration::from_secs(10), async {
            let (left, right) = connect_with_vnet(&a, &b).await.unwrap();
            for (agent, public, private) in [
                (&a, VNET_GLOBAL_IPA, VNET_LOCAL_IPA),
                (&b, VNET_GLOBAL_IPB, VNET_LOCAL_IPB),
            ] {
                let candidates = agent.get_local_candidates().await.unwrap();
                assert_eq!(candidates.len(), 1);
                assert_eq!(
                    candidates[0].candidate_type(),
                    CandidateType::ServerReflexive
                );
                assert_eq!(candidates[0].addr().ip().to_string(), public);
                assert!(!candidates[0].marshal().contains(private));
            }
            let mut buf = [0; 4];
            left.send(b"ping").await.unwrap();
            assert_eq!(right.recv(&mut buf).await.unwrap(), 4);
            assert_eq!(&buf, b"ping");
            right.send(b"pong").await.unwrap();
            assert_eq!(left.recv(&mut buf).await.unwrap(), 4);
            assert_eq!(&buf, b"pong");
        })
        .await
        .unwrap();
        a.close().await.unwrap();
        b.close().await.unwrap();
        v.close().await.unwrap();
    }

    #[test]
    fn test_ephemeral_udp_constructor() {
        assert!(
            EphemeralUDP::new(3000, 2999).is_err(),
            "EphemeralUDP should not allow invalid port range"
        );

        let e = EphemeralUDP::default();
        assert_eq!(e.port_min(), 0, "EphemeralUDP should default port_min to 0");
        assert_eq!(e.port_max(), 0, "EphemeralUDP should default port_max to 0");
    }

    #[test]
    fn test_ephemeral_udp_set_ports() {
        let mut e = EphemeralUDP::default();

        assert!(
            e.set_ports(3000, 2999).is_err(),
            "EphemeralUDP should not allow invalid port range"
        );

        assert!(
            e.set_ports(6000, 6001).is_ok(),
            "EphemeralUDP::set_ports should allow valid port range"
        );

        assert_eq!(
            e.port_min(),
            6000,
            "Ports set with `EphemeralUDP::set_ports` should be reflected"
        );
        assert_eq!(
            e.port_max(),
            6001,
            "Ports set with `EphemeralUDP::set_ports` should be reflected"
        );
    }
}
