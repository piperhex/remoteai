//! Optional source restrictions for a single embedded instance, never process-wide.
use std::{
    net::{IpAddr, SocketAddr},
    sync::{Arc, Mutex, Weak},
};

use super::{
    IpVersion,
    tcp::TcpBindOptions,
    udp::{UdpBindOptions, VirtualUdpSocket},
};
use crate::proto::peer_rpc::GetIpListResponse;

/// None keeps platform routing. An empty list disables the transport, including
/// outbound direct connections initiated in response to a peer's listener list.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct CandidatePolicy {
    pub tcp: Option<Vec<IpAddr>>,
    pub udp: Option<Vec<IpAddr>>,
    /// Candidate exclusions do not remove physical routes to the discovery service.
    pub blocked_tcp: Vec<IpAddr>,
    pub blocked_udp: Vec<IpAddr>,
}

/// A UDP listener bound to a specific adapter cannot receive the usual loopback
/// control packet. Only allow this instance's current listener to send the probe.
#[derive(Default)]
pub(crate) struct BoundListeners(Mutex<Vec<Weak<dyn VirtualUdpSocket>>>);

impl BoundListeners {
    pub(crate) fn remember(&self, socket: Arc<dyn VirtualUdpSocket>) -> anyhow::Result<()> {
        let mut listeners = self
            .0
            .lock()
            .map_err(|_| anyhow::anyhow!("listener registry unavailable"))?;
        listeners.retain(|socket| socket.strong_count() != 0);
        listeners.push(Arc::downgrade(&socket));
        Ok(())
    }

    pub(crate) fn find(&self, port: u16, ipv6: bool) -> anyhow::Result<Arc<dyn VirtualUdpSocket>> {
        let listeners = self
            .0
            .lock()
            .map_err(|_| anyhow::anyhow!("listener registry unavailable"))?;
        listeners
            .iter()
            .filter_map(Weak::upgrade)
            .find(|socket| {
                socket
                    .local_addr()
                    .is_ok_and(|addr| addr.port() == port && addr.is_ipv6() == ipv6)
            })
            .ok_or_else(|| anyhow::anyhow!("no matching UDP listener"))
    }
}

impl CandidatePolicy {
    /// Private peers require an allowed interface, even when that interface has a public mapping.
    pub fn local_network(ip: IpAddr) -> bool {
        match ip.to_canonical() {
            IpAddr::V4(ip) => {
                ip.is_private()
                    || ip.is_loopback()
                    || ip.is_link_local()
                    || (ip.octets()[0] == 100 && (64..=127).contains(&ip.octets()[1]))
            }
            IpAddr::V6(ip) => {
                ip.is_unique_local() || ip.is_loopback() || ip.is_unicast_link_local()
            }
        }
    }

    pub fn tcp_enabled(&self) -> bool {
        self.tcp.as_ref().is_none_or(|ips| !ips.is_empty())
    }

    pub fn udp_enabled(&self) -> bool {
        self.udp.as_ref().is_none_or(|ips| !ips.is_empty())
    }

    pub(crate) fn bind_tcp(
        &self,
        options: &mut TcpBindOptions,
        remote: Option<SocketAddr>,
    ) -> anyhow::Result<()> {
        if options.need_protect
            && let Some(ips) = &self.tcp
        {
            let v6 = remote.map_or(options.context.ip_version == IpVersion::V6, |addr| {
                addr.is_ipv6()
            });
            restrict(&mut options.local_addr, ips, v6)?;
            if let Some(remote) = remote {
                anyhow::ensure!(
                    options.local_addr.is_some_and(
                        |local| local.is_ipv6() == remote.ip().to_canonical().is_ipv6()
                    ),
                    "destination address family disabled"
                );
            }
        }
        Ok(())
    }

    pub(crate) fn bind_udp(&self, options: &mut UdpBindOptions) -> anyhow::Result<()> {
        // Internal control packets use a separate loopback socket, never a published candidate.
        if options.need_protect
            && let Some(ips) = &self.udp
        {
            restrict(
                &mut options.local_addr,
                ips,
                options.context.ip_version == IpVersion::V6,
            )?;
        }
        Ok(())
    }

    fn transport(&self, udp: bool) -> (&Option<Vec<IpAddr>>, &[IpAddr]) {
        if udp {
            (&self.udp, &self.blocked_udp)
        } else {
            (&self.tcp, &self.blocked_tcp)
        }
    }

    pub(crate) fn allows_mapping(&self, udp: bool, ip: IpAddr) -> bool {
        let (sources, blocked) = self.transport(udp);
        let ip = ip.to_canonical();
        !blocked.contains(&ip)
            && sources
                .as_ref()
                .is_none_or(|ips| ips.iter().any(|source| source.is_ipv4() == ip.is_ipv4()))
    }

    pub(crate) fn allows_host(&self, udp: bool, ip: IpAddr) -> bool {
        let (sources, blocked) = self.transport(udp);
        !blocked.contains(&ip) && sources.as_ref().is_none_or(|ips| ips.contains(&ip))
    }

    pub(crate) fn allows_udp(&self, ip: IpAddr) -> bool {
        self.allows_host(true, ip)
    }

    /// Direct peer URLs cannot use a suppressed LAN candidate. Public hole punching
    /// uses the separate mapping checks in the STUN collector.
    pub(crate) fn direct_sources(
        &self,
        udp: bool,
        peer: IpAddr,
    ) -> anyhow::Result<Option<Vec<SocketAddr>>> {
        let (sources, blocked) = self.transport(udp);
        let Some(sources) = sources.as_ref().filter(|_| !blocked.is_empty()) else {
            return Ok(None);
        };
        let public_filter = !Self::local_network(peer)
            && blocked
                .iter()
                .any(|ip| ip.is_ipv4() == peer.is_ipv4() && !Self::local_network(*ip));
        let eligible: Vec<_> = sources
            .iter()
            .copied()
            .filter(|ip| ip.is_ipv4() == peer.is_ipv4())
            .filter(|ip| !public_filter || !Self::local_network(*ip))
            .filter(|ip| !blocked.contains(ip))
            .map(|ip| SocketAddr::new(ip, 0))
            .collect();
        anyhow::ensure!(!eligible.is_empty(), "no enabled direct candidate");
        Ok(Some(eligible))
    }

    pub(crate) fn filter_interfaces(&self, response: &mut GetIpListResponse) {
        let keep = |ip| self.allows_udp(ip) || self.allows_host(false, ip);
        let mapped = |ip| self.allows_mapping(true, ip) || self.allows_mapping(false, ip);
        response
            .interface_ipv4s
            .retain(|ip| keep(IpAddr::V4((*ip).into())));
        response
            .interface_ipv6s
            .retain(|ip| keep(IpAddr::V6((*ip).into())));
        response.public_ipv4 = response
            .public_ipv4
            .filter(|ip| mapped(IpAddr::V4((*ip).into())));
        response.public_ipv6 = response
            .public_ipv6
            .filter(|ip| mapped(IpAddr::V6((*ip).into())));
    }
}

fn restrict(local: &mut Option<SocketAddr>, ips: &[IpAddr], prefer_v6: bool) -> anyhow::Result<()> {
    if let Some(addr) = local
        && !addr.ip().is_unspecified()
    {
        anyhow::ensure!(ips.contains(&addr.ip()), "source address disabled");
        return Ok(());
    }
    let v6 = local.map_or(prefer_v6, |addr| addr.is_ipv6());
    let ip = ips
        .iter()
        .find(|ip| ip.is_ipv6() == v6)
        .ok_or_else(|| anyhow::anyhow!("no enabled source address"))?;
    *local = Some(SocketAddr::new(*ip, local.map_or(0, |addr| addr.port())));
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn physical_sources_remain_available_for_stun_but_candidates_obey_their_own_rules() {
        let lan: std::net::Ipv4Addr = "192.168.1.7".parse().unwrap();
        let exit: std::net::Ipv4Addr = "203.0.113.7".parse().unwrap();
        let other: std::net::Ipv4Addr = "203.0.113.8".parse().unwrap();
        let policy = CandidatePolicy {
            tcp: Some(vec![lan.into()]),
            udp: Some(vec![lan.into()]),
            blocked_tcp: vec![lan.into(), exit.into()],
            blocked_udp: vec![lan.into(), other.into()],
        };
        let mut socket = UdpBindOptions::stun_probe();
        policy.bind_udp(&mut socket).unwrap();
        assert_eq!(socket.local_addr.unwrap().ip(), IpAddr::V4(lan));
        assert!(policy.allows_mapping(true, exit.into()));
        assert!(!policy.allows_mapping(false, exit.into()));
        assert!(!policy.allows_mapping(true, other.into()));
        assert!(!policy.allows_mapping(true, "2001:db8::2".parse().unwrap()));
        assert!(policy.direct_sources(true, lan.into()).is_err());
        assert!(policy.direct_sources(false, lan.into()).is_err());
        let mut list = GetIpListResponse {
            interface_ipv4s: vec![lan.into()],
            public_ipv4: Some(exit.into()),
            ..Default::default()
        };
        policy.filter_interfaces(&mut list);
        assert!(list.interface_ipv4s.is_empty());
        assert!(list.public_ipv4.is_some());
        list.public_ipv4 = Some(lan.into());
        policy.filter_interfaces(&mut list);
        assert!(list.public_ipv4.is_none());
    }

    #[test]
    fn policies_pin_wildcards_preserve_ports_and_reject_forbidden_sources() {
        let lan = "192.168.1.7".parse().unwrap();
        let v6 = "fd00::7".parse().unwrap();
        let policy = CandidatePolicy {
            tcp: Some(vec![lan]),
            udp: Some(vec![v6]),
            ..Default::default()
        };
        let mut tcp =
            TcpBindOptions::default().with_local_addr(Some("0.0.0.0:9000".parse().unwrap()));
        policy.bind_tcp(&mut tcp, None).unwrap();
        assert_eq!(tcp.local_addr, Some(SocketAddr::new(lan, 9000)));
        assert!(
            policy
                .bind_tcp(&mut tcp, Some("[fd00::2]:9000".parse().unwrap()))
                .is_err()
        );
        tcp.local_addr = Some("10.0.0.7:9000".parse().unwrap());
        assert!(policy.bind_tcp(&mut tcp, None).is_err());
        let mut udp = UdpBindOptions::hole_punch_candidate();
        assert!(policy.bind_udp(&mut udp).is_err());
        udp.context.ip_version = IpVersion::V6;
        policy.bind_udp(&mut udp).unwrap();
        assert_eq!(udp.local_addr, Some(SocketAddr::new(v6, 0)));
        let mut control = UdpBindOptions::hole_punch_control().with_need_protect(false);
        policy.bind_udp(&mut control).unwrap();
        assert_eq!(control.local_addr, None);
    }

    #[test]
    fn a_disabled_transport_cannot_dial_or_listen() {
        let policy = CandidatePolicy {
            tcp: Some(vec![]),
            udp: Some(vec![]),
            ..Default::default()
        };
        assert!(
            policy
                .bind_tcp(&mut TcpBindOptions::default(), None)
                .is_err()
        );
        assert!(
            policy
                .bind_udp(&mut UdpBindOptions::direct_connect())
                .is_err()
        );
        assert!(policy.bind_udp(&mut UdpBindOptions::stun_probe()).is_err());
        assert!(
            policy
                .bind_udp(&mut UdpBindOptions::port_bound_listener(
                    "0.0.0.0:15000".parse().unwrap()
                ))
                .is_err()
        );
    }
}
