//! Discover actual exits without publishing host candidates or starting a chat session.
mod binding;
pub(crate) use binding::tcp_binding;
#[cfg(test)]
mod tests;

use super::{
    policy::{self, Protocol, Settings},
    servers::Endpoint,
    Servers,
};
use crate::native_rtc::IpFamily;
use futures_util::{stream, StreamExt};
use serde::Serialize;
use std::{
    collections::{BTreeMap, BTreeSet},
    net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr},
    sync::{Arc, Weak},
    time::Duration,
};
use tokio::{
    sync::{Mutex, OnceCell},
    time::timeout,
};

const DNS_TIMEOUT: Duration = Duration::from_millis(2400);
const LOOKUP_TIMEOUT: Duration = Duration::from_secs(7);
const CONCURRENCY: usize = 24;

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize)]
struct Mapping {
    ip: IpAddr,
    source: IpAddr,
    protocol: Protocol,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
enum Status {
    Disabled,
    Failed,
    Partial,
    Complete,
}

#[derive(Clone, Debug, Serialize)]
pub(crate) struct Report {
    status: Status,
    mappings: BTreeSet<Mapping>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
struct Probe {
    source: IpAddr,
    server: SocketAddr,
    protocol: Protocol,
}

fn usable(ip: IpAddr) -> bool {
    policy::valid(ip)
        && match ip {
            IpAddr::V4(ip) => !(ip.is_link_local() || matches!(ip.octets(), [198, 18 | 19, _, _])),
            IpAddr::V6(ip) => !ip.is_unicast_link_local(),
        }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Plan {
    targets: BTreeSet<(Endpoint, Protocol)>,
    sources: BTreeSet<IpAddr>,
    family: IpFamily,
    disabled: bool,
}

impl Plan {
    pub(super) fn new(
        settings: Settings,
        servers: Servers,
        sources: impl Iterator<Item = IpAddr>,
    ) -> Self {
        let family = settings.paths().family;
        Self {
            targets: servers.targets(&settings),
            // A blocked host is still a valid source for discovering a different, translated address.
            sources: sources.filter(|ip| family.allows(*ip)).collect(),
            family,
            disabled: !settings.probes(Protocol::Tcp) && !settings.probes(Protocol::Udp),
        }
    }

    async fn resolve(&self) -> BTreeSet<(SocketAddr, Protocol)> {
        let mut hosts = BTreeMap::<String, Vec<_>>::new();
        for (target, protocol) in &self.targets {
            hosts
                .entry(target.host.clone())
                .or_default()
                .push((target.port, *protocol));
        }
        let mut queries = stream::iter(hosts)
            .map(|(host, ports)| async move {
                let query = csw_chat_connectivity::binding_addresses(&host);
                (timeout(DNS_TIMEOUT, query).await.unwrap_or_default(), ports)
            })
            .buffer_unordered(CONCURRENCY);
        let mut endpoints = BTreeSet::new();
        while let Some((addresses, ports)) = queries.next().await {
            for ip in addresses.into_iter().filter(|ip| self.family.allows(*ip)) {
                endpoints.extend(
                    ports
                        .iter()
                        .map(|(port, protocol)| (SocketAddr::new(ip, *port), *protocol)),
                );
            }
        }
        endpoints
    }

    async fn collect(&self, mappings: &mut BTreeSet<Mapping>) -> bool {
        let endpoints = self.resolve().await;
        let mut sources = self.sources.clone();
        // The default route can still work when enumeration fails or changes during a refresh.
        for (server, _) in &endpoints {
            if !sources.iter().any(|ip| ip.is_ipv4() == server.is_ipv4()) {
                sources.insert(if server.is_ipv4() {
                    Ipv4Addr::UNSPECIFIED.into()
                } else {
                    Ipv6Addr::UNSPECIFIED.into()
                });
            }
        }
        let probes = endpoints
            .iter()
            .flat_map(|&(server, protocol)| {
                sources.iter().filter_map(move |&source| {
                    (source.is_ipv4() == server.is_ipv4()).then_some(Probe {
                        source,
                        server,
                        protocol,
                    })
                })
            })
            .collect::<Vec<_>>();
        let mut pending = stream::iter(probes)
            .map(binding::observe)
            .buffer_unordered(CONCURRENCY);
        while let Some(result) = pending.next().await {
            if let Some(mapping) = result.filter(|item| self.family.allows(item.ip)) {
                mappings.insert(mapping);
            }
        }
        self.covers_routes(mappings)
    }

    fn covers_routes(&self, mappings: &BTreeSet<Mapping>) -> bool {
        // One successful TCP route and one unrelated UDP route do not cover both adapters.
        let expected: BTreeSet<_> = self.targets.iter().map(|(_, protocol)| *protocol).collect();
        expected.into_iter().all(|protocol| {
            let observed: BTreeSet<_> = mappings
                .iter()
                .filter(|item| item.protocol == protocol)
                .map(|item| item.source)
                .collect();
            !observed.is_empty() && self.sources.is_subset(&observed)
        })
    }

    async fn run(&self) -> Report {
        let mut mappings = BTreeSet::new();
        let complete = timeout(LOOKUP_TIMEOUT, self.collect(&mut mappings))
            .await
            .unwrap_or(false);
        let status = if self.disabled {
            Status::Disabled
        } else if mappings.is_empty() {
            Status::Failed
        } else if complete {
            Status::Complete
        } else {
            Status::Partial
        };
        Report { status, mappings }
    }
}

/// Concurrent viewers share a live lookup. A subsequent refresh always re-queries the servers.
#[derive(Default)]
pub(crate) struct Discovery(Mutex<Option<(Plan, Weak<OnceCell<Report>>)>>);

impl Discovery {
    pub(super) async fn lookup(&self, plan: Plan) -> Report {
        let current = {
            let mut active = self.0.lock().await;
            let current = active
                .as_ref()
                .filter(|(saved, _)| *saved == plan)
                .and_then(|(_, pending)| pending.upgrade())
                .unwrap_or_default();
            *active = Some((plan.clone(), Arc::downgrade(&current)));
            current
        };
        current.get_or_init(|| plan.run()).await.clone()
    }
}
