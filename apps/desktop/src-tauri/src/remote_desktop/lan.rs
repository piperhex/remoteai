//! Only directly connected private IPv4 networks may carry tablet media.
//! Use the real interface prefix for both inbound and outbound packets.
use netdev::interface::InterfaceType;
use std::net::{IpAddr, Ipv4Addr};

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) struct Link {
    pub local: Ipv4Addr,
    mask: u32,
}

impl Link {
    fn new(local: Ipv4Addr, prefix: u8) -> Option<Self> {
        if !local.is_private() || !(8..=30).contains(&prefix) {
            return None;
        }
        Some(Self {
            local,
            mask: u32::MAX << (32 - prefix),
        })
    }

    pub(crate) fn allows(self, remote: IpAddr) -> bool {
        let IpAddr::V4(peer) = remote else {
            return false;
        };
        let host = u32::from(peer) & !self.mask;
        peer.is_private()
            && peer != self.local
            && host > 0
            && host != !self.mask
            && (u32::from(peer) ^ u32::from(self.local)) & self.mask == 0
    }
}

pub(crate) fn links() -> Vec<Link> {
    let mut links = vec![];
    for nic in netdev::get_interfaces() {
        if !nic.is_up()
            || nic.is_loopback()
            || nic.is_point_to_point()
            || nic.is_tun()
            || !matches!(
                nic.if_type,
                InterfaceType::Ethernet
                    | InterfaceType::Wireless80211
                    | InterfaceType::GigabitEthernet
                    | InterfaceType::FastEthernetT
                    | InterfaceType::FastEthernetFx
            )
        {
            continue;
        }
        // Routed interfaces first. Keep isolated, offline Wi-Fi and Ethernet links usable too.
        let routed = nic.gateway.is_some();
        for address in nic.ipv4 {
            if let Some(link) = Link::new(address.addr(), address.prefix_len()) {
                links.push((!routed, link));
            }
        }
    }
    links.sort_by_key(|(offline, _)| *offline);
    links.into_iter().map(|(_, link)| link).take(8).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn local_only_filters_both_non_local_private_and_public_candidates() {
        let lan = Link::new(Ipv4Addr::new(192, 168, 5, 109), 23).unwrap();
        for ip in ["192.168.5.225", "192.168.4.1"] {
            assert!(lan.allows(ip.parse().unwrap()));
        }
        for ip in [
            "192.168.5.109",
            "192.168.5.255",
            "192.168.4.0",
            "192.168.6.1",
            "10.0.0.1",
            "127.0.0.1",
            "1.1.1.1",
            "::1",
            "::ffff:192.168.5.1",
        ] {
            assert!(!lan.allows(ip.parse().unwrap()));
        }
        assert!(Link::new(Ipv4Addr::LOCALHOST, 24).is_none());
        assert!(Link::new(lan.local, 0).is_none());
    }
}
