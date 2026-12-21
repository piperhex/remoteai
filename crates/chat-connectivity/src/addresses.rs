use crate::{Error, Result};
use network_interface::{NetworkInterface, NetworkInterfaceConfig};
use std::{
    collections::{BTreeMap, BTreeSet},
    net::IpAddr,
};

/// Interface candidates before signaling limits and the user's address rules.
/// ICE can additionally use link-local addresses which native TCP cannot advertise.
#[derive(Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalCandidate {
    pub ip: IpAddr,
    pub interfaces: BTreeSet<String>,
    pub ice_only: bool,
}

/// Read the current adapters without probing a remote host or starting a session.
pub fn local_candidates() -> Result<Vec<LocalCandidate>> {
    let interfaces = NetworkInterface::show().map_err(|_| Error::Unavailable)?;
    Ok(candidates(interfaces.into_iter().flat_map(|interface| {
        interface
            .addr
            .into_iter()
            .map(move |address| (address.ip(), interface.name.clone()))
    })))
}

fn candidates(addresses: impl Iterator<Item = (IpAddr, String)>) -> Vec<LocalCandidate> {
    let mut names = BTreeMap::<IpAddr, BTreeSet<String>>::new();
    for (ip, name) in addresses {
        let ip = ip.to_canonical();
        if ip.is_loopback()
            || ip.is_unspecified()
            || ip.is_multicast()
            || matches!(ip, IpAddr::V4(v4) if !(1..224).contains(&v4.octets()[0]))
        {
            continue;
        }
        names.entry(ip).or_default().insert(name);
    }
    names
        .into_iter()
        .map(|(ip, interfaces)| LocalCandidate {
            ip,
            interfaces,
            ice_only: !usable(ip),
        })
        .collect()
}

/// Enumerates usable unicast interface addresses without opening network connections.
pub fn local_addresses() -> Result<Vec<String>> {
    let mut addresses: Vec<_> = local_candidates()?
        .into_iter()
        .filter(|candidate| !candidate.ice_only)
        .map(|candidate| candidate.ip.to_string())
        .collect();
    addresses.sort();
    Ok(addresses)
}

fn usable(ip: std::net::IpAddr) -> bool {
    if ip.is_loopback() || ip.is_unspecified() || ip.is_multicast() {
        return false;
    }
    match ip {
        std::net::IpAddr::V4(ip) => !ip.is_link_local() && (1..224).contains(&ip.octets()[0]),
        std::net::IpAddr::V6(ip) => {
            ip.segments()[0] & 0xe000 == 0x2000 || ip.segments()[0] & 0xfe00 == 0xfc00
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn candidates_include_all_adapters_before_the_tcp_budget() {
        let found = candidates(
            [
                ("127.0.0.1", "lo"),
                ("::", "lo"),
                ("ff02::1", "vpn"),
                ("255.255.255.255", "lan"),
                ("192.168.1.7", "lan"),
                ("::ffff:192.168.1.7", "vpn"),
                ("fe80::7", "lan"),
                ("10.0.0.1", "v1"),
                ("10.0.0.2", "v2"),
                ("10.0.0.3", "v3"),
                ("10.0.0.4", "v4"),
                ("fd00::7", "lan"),
                ("2001:db8::8", "wan"),
            ]
            .into_iter()
            .map(|(ip, name)| (ip.parse().unwrap(), name.to_owned())),
        );
        assert_eq!(found.len(), 8);
        assert_eq!(
            found[4].interfaces,
            BTreeSet::from(["lan".into(), "vpn".into()])
        );
        assert_eq!(found.iter().filter(|c| c.ice_only).count(), 1);
        assert!(found.last().unwrap().ice_only);
    }
}
