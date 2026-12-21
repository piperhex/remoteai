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
    /// Exclude local candidates before host sockets are allocated. STUN sockets
    /// must also bind a specific permitted source when a denylist is present.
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

/// A UDP connect only asks the kernel for its preferred source. No probe is
/// sent until a socket is bound to an explicitly permitted address.
pub(crate) async fn stun_source(
    server: SocketAddr,
    excluded: &HashSet<IpAddr>,
    net: &util::vnet::net::Net,
) -> Option<SocketAddr> {
    let wildcard = if server.is_ipv4() {
        SocketAddr::from(([0; 4], 0))
    } else {
        SocketAddr::from(([0; 16], 0))
    };
    if excluded.is_empty() {
        return Some(wildcard);
    }
    let route = tokio::net::UdpSocket::bind(wildcard).await.ok()?;
    route.connect(server).await.ok()?;
    let preferred = route.local_addr().ok()?.ip();
    if !preferred.is_unspecified() && !excluded.contains(&preferred.to_canonical()) {
        return Some(SocketAddr::new(preferred, 0));
    }
    let interfaces = net.get_interfaces().await;
    let fallback = interfaces
        .iter()
        .flat_map(|interface| interface.addrs())
        .map(|ip| ip.addr())
        .filter(|ip| {
            ip.is_ipv4() == server.is_ipv4()
                && !ip.is_loopback()
                && !ip.is_unspecified()
                && !ip.is_multicast()
                && !excluded.contains(&ip.to_canonical())
        })
        .min_by_key(|ip| match ip {
            IpAddr::V4(ip) => ip.is_link_local(),
            IpAddr::V6(ip) => ip.is_unicast_link_local(),
        })?;
    Some(SocketAddr::new(fallback, 0))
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
    use super::EphemeralUDP;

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
