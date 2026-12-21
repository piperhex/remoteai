//! Select an instance-owned underlay without modifying system routes or proxy configuration.
use easytier::common::config::TomlConfig;

use crate::{Config, Result};

/// Resolve an authenticated binding server for adapter-by-adapter discovery. On Windows a
/// synthetic VPN answer cannot be used on a physical adapter, so also ask its own DNS server.
pub async fn binding_addresses(host: &str) -> Vec<std::net::IpAddr> {
    let mut addresses: Vec<_> = tokio::net::lookup_host((host, 0))
        .await
        .into_iter()
        .flatten()
        .map(|address| address.ip().to_canonical())
        .collect();
    #[cfg(windows)]
    if addresses
        .iter()
        .any(|ip| matches!(ip, std::net::IpAddr::V4(ip) if windows::synthetic(*ip)))
    {
        if let Ok(Some(interface)) = windows::detect().await {
            if let Ok(real) = dns::resolve(host, &interface).await {
                addresses.extend(real);
            }
        }
    }
    addresses.sort_unstable();
    addresses.dedup();
    addresses
}

#[cfg(windows)]
mod dns;
#[cfg(windows)]
mod windows;

#[derive(Default)]
pub(crate) struct Plan {
    #[cfg(windows)]
    selected: Option<windows::Interface>,
    #[cfg(windows)]
    watch: bool,
}

pub(crate) async fn prepare(
    config: &mut Config,
    policy: &mut crate::CandidatePolicy,
) -> Result<Plan> {
    let plan = select(config, policy).await?;
    crate::candidates::resolve_servers(config, policy).await?;
    if !policy.blocked_tcp.is_empty() || !policy.blocked_udp.is_empty() {
        prefer_routes(config, policy).await;
    }
    Ok(plan)
}

/// Avoid picking the first virtual adapter by IP sort order when every LAN candidate is hidden.
async fn prefer_routes(config: &Config, policy: &mut crate::CandidatePolicy) {
    use std::net::{Ipv4Addr, Ipv6Addr};
    let Some(server) = config
        .servers
        .iter()
        .find_map(|server| url::Url::parse(server).ok())
    else {
        return;
    };
    let Some(host) = server.host_str() else {
        return;
    };
    let lookup = binding_addresses(host.trim_matches(['[', ']']));
    let Ok(addresses) = tokio::time::timeout(std::time::Duration::from_secs(2), lookup).await
    else {
        return;
    };
    for ip in addresses {
        let wildcard = if ip.is_ipv4() {
            std::net::IpAddr::V4(Ipv4Addr::UNSPECIFIED)
        } else {
            std::net::IpAddr::V6(Ipv6Addr::UNSPECIFIED)
        };
        let Ok(socket) = tokio::net::UdpSocket::bind((wildcard, 0)).await else {
            continue;
        };
        if socket
            .connect((ip, server.port().unwrap_or(0)))
            .await
            .is_err()
        {
            continue;
        }
        let Ok(local) = socket.local_addr() else {
            continue;
        };
        for ips in [&mut policy.tcp, &mut policy.udp].into_iter().flatten() {
            ips.sort_by_key(|candidate| *candidate != local.ip());
        }
    }
}

async fn select(config: &mut Config, policy: &crate::CandidatePolicy) -> Result<Plan> {
    #[cfg(windows)]
    {
        // Local coordinators and fixtures must retain loopback routing even with a VPN enabled.
        if config.servers.iter().any(|server| {
            url::Url::parse(server).ok().is_some_and(|url| {
                url.host_str() == Some("localhost")
                    || url.host_str().is_some_and(|host| {
                        host.trim_matches(['[', ']'])
                            .parse::<std::net::IpAddr>()
                            .is_ok_and(|address| address.is_loopback())
                    })
            })
        }) {
            return Ok(Plan::default());
        }
        let selected = windows::detect().await?;
        if let Some(interface) = &selected {
            let allowed = |ips: &Option<Vec<std::net::IpAddr>>| {
                ips.as_ref()
                    .is_none_or(|ips| ips.contains(&interface.ipv4.into()))
            };
            if !allowed(&policy.tcp) && !allowed(&policy.udp) {
                // Explicit sources take precedence over automatic VPN bypass.
                return Ok(Plan::default());
            }
            dns::resolve_config(config, interface, |scheme, ip| {
                crate::candidates::supports(policy, scheme, ip.is_ipv6())
            })
            .await?;
        }
        Ok(Plan {
            selected,
            watch: true,
        })
    }
    #[cfg(not(windows))]
    {
        let _ = (config, policy);
        Ok(Plan::default())
    }
}

impl Plan {
    pub(crate) fn apply(&self, core: &TomlConfig) {
        #[cfg(windows)]
        core.set_outbound_interface(
            self.selected
                .as_ref()
                .map(|interface| interface.name.clone()),
        );
        #[cfg(not(windows))]
        let _core = core;
    }

    pub(crate) fn local_ipv4(&self) -> Option<std::net::Ipv4Addr> {
        #[cfg(windows)]
        {
            self.selected.as_ref().map(|interface| interface.ipv4)
        }
        #[cfg(not(windows))]
        {
            None
        }
    }

    pub(crate) async fn changed(&self) {
        #[cfg(windows)]
        if self.watch {
            loop {
                tokio::time::sleep(std::time::Duration::from_secs(10)).await;
                if let Ok(selected) = windows::detect().await {
                    if selected != self.selected {
                        return;
                    }
                }
            }
        }
        std::future::pending::<()>().await;
    }
}
