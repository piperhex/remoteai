//! Filtered TCP sessions verify mappings on the listening port before admitting a public peer.
#[cfg(test)]
mod tests;
use super::{authority::Address, network::socket, service::Group, Error, Result};
use crate::remote_chat::p2p::{tcp_binding, TcpSources};
use csw_chat_connectivity::CandidatePolicy;
use futures_util::{stream, StreamExt};
use std::{
    collections::BTreeSet,
    net::{IpAddr, SocketAddr},
    sync::Arc,
    time::Duration,
};
use tokio::{
    net::TcpStream,
    sync::{watch, OnceCell},
    time::timeout,
};

const MAX_CONCURRENT: usize = 12;
const PROBE_TIMEOUT: Duration = Duration::from_millis(1500);
const DISCOVERY_TIMEOUT: Duration = Duration::from_secs(5);

struct Binding {
    source: IpAddr,
    mapped: Address,
    // Closing the discovery socket can tear down a NAT mapping before simultaneous open.
    _socket: TcpStream,
}

#[derive(Clone)]
pub(super) struct Listener {
    pub port: u16,
    pub stop: watch::Sender<bool>,
    bindings: Arc<OnceCell<Vec<Binding>>>,
}

impl Listener {
    pub fn new(port: u16, stop: watch::Sender<bool>) -> Self {
        Self {
            port,
            stop,
            bindings: Default::default(),
        }
    }

    async fn bindings(&self, group: &Group, ipv6: bool) -> Result<&[Binding]> {
        let mut stopped = self.stop.subscribe();
        if *stopped.borrow() {
            return Err(Error::Closed);
        }
        let pending = self
            .bindings
            .get_or_init(|| collect(group, self.port, ipv6));
        tokio::select! {
            biased;
            _ = group.stopped() => Err(Error::Closed),
            _ = stopped.changed() => Err(Error::Closed),
            result = pending => Ok(result.as_slice()),
        }
    }

    /// A remote signal may arrive before our mapping report. Wait for the same discovery
    /// round so the dial budget is not exhausted while STUN is pending. LAN dials need no STUN.
    pub async fn outbound_sources(
        &self,
        group: &Group,
        address: &Address,
        ipv6: bool,
    ) -> Result<Option<Vec<IpAddr>>> {
        if group.grant.servers.contains(address) {
            return Ok(group.sources.bind.clone());
        }
        let ip: IpAddr = address.host.parse().map_err(|_| Error::Invalid)?;
        if ip.is_ipv6() != ipv6 {
            return Err(Error::Invalid);
        }
        if !group.sources.blocked.is_empty() && !CandidatePolicy::local_network(ip) {
            self.bindings(group, ipv6).await?;
        }
        Ok(self.peer_sources(&group.sources, ip))
    }

    pub fn peer_sources(&self, policy: &TcpSources, peer: IpAddr) -> Option<Vec<IpAddr>> {
        if policy.blocked.is_empty() || CandidatePolicy::local_network(peer) {
            return policy.hosts.clone();
        }
        let mut sources = BTreeSet::new();
        if let Some(bindings) = self.bindings.get() {
            sources.extend(bindings.iter().map(|binding| binding.source));
        }
        // A directly assigned global IP needs no NAT translation to reach a public peer.
        sources.extend(
            policy
                .hosts
                .iter()
                .flatten()
                .copied()
                .filter(|ip| !CandidatePolicy::local_network(*ip)),
        );
        Some(sources.into_iter().collect())
    }
}

pub(super) async fn discover(group: &Group, ipv6: bool) -> Result<Vec<Address>> {
    let listener = group
        .listeners
        .lock()
        .await
        .get(&ipv6)
        .cloned()
        .ok_or(Error::Closed)?;
    let bindings = listener.bindings(group, ipv6).await?;
    Ok(bindings.iter().map(|item| item.mapped.clone()).collect())
}

async fn collect(group: &Group, port: u16, ipv6: bool) -> Vec<Binding> {
    let mut result = Vec::new();
    let gather = async {
        let pairs = destinations(group, ipv6).await;
        let mut pending = stream::iter(pairs)
            .map(|(source, server)| async move {
                let operation = probe(SocketAddr::new(source, port), server);
                timeout(PROBE_TIMEOUT, operation).await.ok().flatten()
            })
            .buffer_unordered(MAX_CONCURRENT);
        while let Some(binding) = pending.next().await {
            if let Some(binding) =
                binding.filter(|item| allowed(&group.sources, &item.mapped, ipv6))
            {
                result.push(binding);
            }
        }
    };
    // Keep verified routes even if a virtual adapter stalls.
    if timeout(DISCOVERY_TIMEOUT, gather).await.is_err() {
        eprintln!("TCP discovery reached its time limit");
    }
    result
}

fn allowed(policy: &TcpSources, address: &Address, ipv6: bool) -> bool {
    address.valid_peer()
        && address
            .host
            .parse::<IpAddr>()
            .is_ok_and(|ip| ip.is_ipv6() == ipv6 && !policy.blocked.contains(&ip))
}

async fn destinations(group: &Group, ipv6: bool) -> BTreeSet<(IpAddr, SocketAddr)> {
    let mut pairs = BTreeSet::new();
    let Some(sources) = &group.sources.bind else {
        return pairs;
    };
    // An authenticated grant has at most two servers. Resolve both under the same deadline.
    let queries = group.grant.servers.iter().map(|server| async move {
        let dns = csw_chat_connectivity::binding_addresses(&server.host);
        let addresses = timeout(Duration::from_secs(2), dns)
            .await
            .unwrap_or_default();
        (addresses, server.port)
    });
    for (addresses, port) in futures_util::future::join_all(queries).await {
        for ip in addresses.into_iter().filter(|ip| ip.is_ipv6() == ipv6) {
            let remote = SocketAddr::new(ip, port);
            pairs.extend(
                sources
                    .iter()
                    .filter(|src| src.is_ipv6() == ipv6)
                    .map(|src| (*src, remote)),
            );
        }
    }
    pairs
}

async fn probe(local: SocketAddr, server: SocketAddr) -> Option<Binding> {
    let mut stream = socket(local.ip(), local.port())
        .ok()?
        .connect(server)
        .await
        .ok()?;
    let observed = tcp_binding(&mut stream).await?;
    Some(Binding {
        source: local.ip(),
        mapped: Address {
            host: observed.ip().to_string(),
            port: observed.port(),
        },
        _socket: stream,
    })
}
