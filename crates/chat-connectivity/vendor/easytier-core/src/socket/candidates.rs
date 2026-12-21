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

    pub(crate) fn allows_udp(&self, ip: IpAddr) -> bool {
        self.udp.as_ref().is_none_or(|ips| ips.contains(&ip))
    }

    pub(crate) fn filter_interfaces(&self, response: &mut GetIpListResponse) {
        // A restricted protocol publishes explicit listener URLs. Only unrestricted
        // wildcard listeners rely on this flat, protocol-independent interface list.
        if self.tcp.is_some() && self.udp.is_some() {
            let keep =
                |ip| self.allows_udp(ip) || self.tcp.as_ref().is_some_and(|ips| ips.contains(&ip));
            response
                .interface_ipv4s
                .retain(|ip| keep(IpAddr::V4((*ip).into())));
            response
                .interface_ipv6s
                .retain(|ip| keep(IpAddr::V6((*ip).into())));
            response.public_ipv4 = response
                .public_ipv4
                .filter(|ip| keep(IpAddr::V4((*ip).into())));
            response.public_ipv6 = response
                .public_ipv6
                .filter(|ip| keep(IpAddr::V6((*ip).into())));
        }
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
    fn policies_pin_wildcards_preserve_ports_and_reject_forbidden_sources() {
        let lan = "192.168.1.7".parse().unwrap();
        let v6 = "fd00::7".parse().unwrap();
        let policy = CandidatePolicy {
            tcp: Some(vec![lan]),
            udp: Some(vec![v6]),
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
