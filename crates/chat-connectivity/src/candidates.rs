//! Restrict the physical EasyTier transports without changing the application stream
//! inside the tunnel or the coordinator's authenticated session grant.
use easytier::common::config::{ConfigLoader, TomlConfig};
use easytier_core::socket::candidates::CandidatePolicy;
use std::net::{IpAddr, SocketAddr};
use url::Url;

use crate::{Config, Error, Result};

pub(crate) fn restrict_servers(config: &mut Config, policy: &CandidatePolicy) -> Result<()> {
    config.servers.retain(|server| {
        Url::parse(server).is_ok_and(|url| {
            let host = url.host_str().unwrap_or_default().trim_matches(['[', ']']);
            match host.parse::<IpAddr>() {
                Ok(ip) => supports(policy, url.scheme(), ip.to_canonical().is_ipv6()),
                Err(_) => {
                    supports(policy, url.scheme(), false) || supports(policy, url.scheme(), true)
                }
            }
        })
    });
    if config.servers.is_empty() {
        return Err(Error::Unavailable);
    }
    Ok(())
}

/// Discovery and STUN have to use a family available to the selected transport.
pub(super) fn supports(policy: &CandidatePolicy, scheme: &str, ipv6: bool) -> bool {
    let sources = match scheme {
        "tcp" => &policy.tcp,
        "udp" => &policy.udp,
        _ => return false,
    };
    sources
        .as_ref()
        .is_none_or(|ips| ips.iter().any(|ip| ip.is_ipv6() == ipv6))
}

/// Some connector resolvers take the first DNS answer. Resolve single-family
/// hosts here so a mismatched first answer cannot suppress a usable route.
pub(super) async fn resolve_servers(config: &mut Config, policy: &CandidatePolicy) -> Result<()> {
    if policy == &CandidatePolicy::default() {
        return Ok(());
    }
    let mut servers = Vec::new();
    for server in &config.servers {
        let mut url = Url::parse(server).map_err(|_| Error::Invalid)?;
        let host = url
            .host_str()
            .ok_or(Error::Invalid)?
            .trim_matches(['[', ']']);
        let v6 = supports(policy, url.scheme(), true);
        if v6 == supports(policy, url.scheme(), false) || host.parse::<IpAddr>().is_ok() {
            servers.push(server.clone());
            continue;
        }
        let query = tokio::net::lookup_host((host.to_owned(), url.port().ok_or(Error::Invalid)?));
        if let Ok(Ok(mut addresses)) =
            tokio::time::timeout(std::time::Duration::from_secs(2), query).await
        {
            if let Some(ip) = addresses.find(|address| address.ip().to_canonical().is_ipv6() == v6)
            {
                url.set_ip_host(ip.ip().to_canonical())
                    .map_err(|_| Error::Invalid)?;
                servers.push(url.to_string());
            }
        }
    }
    if servers.is_empty() {
        return Err(Error::Unavailable);
    }
    config.servers = servers;
    Ok(())
}

pub(crate) fn apply(
    core: &TomlConfig,
    mut policy: CandidatePolicy,
    preferred: Option<IpAddr>,
) -> Result<()> {
    if policy == CandidatePolicy::default() {
        return Ok(());
    }
    let mut flags = core.get_flags();
    flags.disable_tcp_hole_punching = !policy.tcp_enabled();
    flags.disable_udp_hole_punching = !policy.udp_enabled();
    flags.enable_ipv6 = supports(&policy, "udp", true) || supports(&policy, "tcp", true);
    if !policy.udp_enabled() {
        flags.default_protocol = "tcp".into();
    }
    if !supports(&policy, "udp", false) {
        core.set_stun_servers(Some(Vec::new()));
    }
    if !supports(&policy, "udp", true) {
        core.set_stun_servers_v6(Some(Vec::new()));
    }
    if !supports(&policy, "tcp", false) {
        core.set_tcp_stun_servers(Some(Vec::new()));
    }
    // A router selecting a default interface for UPnP cannot honor per-source restrictions.
    flags.disable_upnp = true;
    let mut listeners = Vec::new();
    for (scheme, ips, blocked) in [
        ("udp", &mut policy.udp, &policy.blocked_udp),
        ("tcp", &mut policy.tcp, &policy.blocked_tcp),
    ] {
        if let Some(ips) = ips {
            if let Some(ip) = preferred {
                ips.sort_by_key(|candidate| *candidate != ip);
            }
            for &ip in ips.iter().filter(|ip| !blocked.contains(ip)) {
                listeners.push(listener(scheme, ip)?);
            }
        } else {
            listeners.push(listener(scheme, std::net::Ipv4Addr::UNSPECIFIED.into())?);
        }
    }
    // A mapping-only session uses outbound rendezvous and dedicated punch sockets.
    if !policy.tcp_enabled() && !policy.udp_enabled() {
        return Err(Error::Unavailable);
    }
    core.set_listeners(listeners);
    core.set_flags(flags);
    core.set_candidate_policy(policy);
    Ok(())
}

fn listener(scheme: &str, ip: IpAddr) -> Result<Url> {
    format!("{scheme}://{}", SocketAddr::new(ip, 0))
        .parse()
        .map_err(|_| Error::Invalid)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn config() -> Config {
        Config {
            session_id: "candidates".into(),
            secret: "ab".repeat(32),
            desktop: true,
            servers: vec![
                "tcp://127.0.0.1:11010".into(),
                "udp://127.0.0.1:11010".into(),
            ],
            stun_servers: vec!["192.0.2.3:3478".into()],
            expires_at: crate::lease::now_ms() + 60_000,
        }
    }

    #[test]
    fn single_protocol_limits_discovery_listeners_stun_and_punching() {
        for tcp in [true, false] {
            let mut config = config();
            let policy = CandidatePolicy {
                tcp: (!tcp).then(Vec::new),
                udp: tcp.then(Vec::new),
                ..Default::default()
            };
            restrict_servers(&mut config, &policy).unwrap();
            let core = config.core().unwrap();
            apply(&core, policy, None).unwrap();
            let expected = if tcp { "tcp" } else { "udp" };
            assert_eq!(core.get_peers().len(), 1);
            assert_eq!(core.get_peers()[0].uri.scheme(), expected);
            let listeners = core.get_listeners().unwrap();
            assert_eq!(listeners.len(), 1);
            assert_eq!(listeners[0].scheme(), expected);
            assert_eq!(core.get_flags().default_protocol, expected);
            assert_eq!(core.get_flags().disable_udp_hole_punching, tcp);
            assert_eq!(core.get_flags().disable_tcp_hole_punching, !tcp);
            assert_eq!(core.get_stun_servers().unwrap().is_empty(), tcp);
            assert_eq!(core.get_tcp_stun_servers().unwrap().is_empty(), !tcp);
        }
    }

    #[test]
    fn only_allowed_interface_protocol_pairs_are_announced() {
        let core = config().core().unwrap();
        let policy = CandidatePolicy {
            tcp: Some(vec![
                "192.168.1.8".parse().unwrap(),
                "fd00::1".parse().unwrap(),
            ]),
            udp: Some(vec!["192.168.1.2".parse().unwrap()]),
            ..Default::default()
        };
        apply(&core, policy, None).unwrap();
        let listeners: Vec<_> = core
            .get_listeners()
            .unwrap()
            .into_iter()
            .map(|url| url.to_string())
            .collect();
        assert_eq!(
            listeners,
            [
                "udp://192.168.1.2:0",
                "tcp://192.168.1.8:0",
                "tcp://[fd00::1]:0"
            ]
        );
    }

    #[test]
    fn no_compatible_discovery_transport_does_not_restore_defaults() {
        let mut config = config();
        config.servers.remove(0);
        let policy = CandidatePolicy {
            tcp: None,
            udp: Some(vec![]),
            ..Default::default()
        };
        assert!(restrict_servers(&mut config, &policy).is_err());
    }

    #[tokio::test]
    async fn discovery_and_stun_cannot_reintroduce_a_disabled_family() {
        for v6 in [true, false] {
            let mut config = config();
            config
                .servers
                .extend(["tcp://[::1]:11010".into(), "udp://[::1]:11010".into()]);
            config.stun_servers.push("[2001:db8::7]:3478".into());
            let ip = if v6 { "::1" } else { "127.0.0.1" }.parse().unwrap();
            let policy = CandidatePolicy {
                tcp: Some(vec![ip]),
                udp: Some(vec![ip]),
                ..Default::default()
            };
            restrict_servers(&mut config, &policy).unwrap();
            assert_eq!(config.servers.len(), 2);
            let host = if v6 { "[::1]" } else { "127.0.0.1" };
            assert!(config.servers.iter().all(|server| server.contains(host)));
            config.servers.push("udp://localhost:11010".into());
            resolve_servers(&mut config, &policy).await.unwrap();
            assert!(config.servers.iter().all(|server| server.contains(host)));
            let core = config.core().unwrap();
            apply(&core, policy, None).unwrap();
            assert_eq!(core.get_flags().enable_ipv6, v6);
            assert_eq!(core.get_stun_servers().unwrap().is_empty(), v6);
            assert_eq!(core.get_tcp_stun_servers().unwrap().is_empty(), v6);
            assert_ne!(core.get_stun_servers_v6().unwrap().is_empty(), v6);
        }
    }
}
