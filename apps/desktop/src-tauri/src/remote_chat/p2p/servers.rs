//! Binding services from the authenticated coordinator. The settings UI cannot supply targets.
use super::policy::{Protocol, Settings};
use serde_json::Value;
use std::collections::BTreeSet;
use url::Url;

const DEFAULT_PORT: u16 = 3478;
const CLOUD_STUN: &str = "onepiper.cloud";
const MAX_ENDPOINTS: usize = 8;

#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub(super) struct Endpoint {
    pub host: String,
    pub port: u16,
}

impl Endpoint {
    fn new(host: &str, port: u16) -> Option<Self> {
        if port < 1024
            || host.is_empty()
            || host.len() > 253
            || !host
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || "-.:".contains(c))
            || (host.contains(':') && host.parse::<std::net::Ipv6Addr>().is_err())
        {
            return None;
        }
        Some(Self {
            host: host.to_ascii_lowercase(),
            port,
        })
    }

    fn parse(value: &str) -> Option<Self> {
        let url = Url::parse(&format!("udp://{value}")).ok()?;
        if !url.username().is_empty()
            || url.password().is_some()
            || !url.path().is_empty()
            || url.query().is_some()
            || url.fragment().is_some()
        {
            return None;
        }
        Self::new(
            url.host_str()?.trim_matches(['[', ']']),
            url.port().unwrap_or(DEFAULT_PORT),
        )
    }
}

#[derive(Default, Clone, Debug, PartialEq, Eq)]
pub(crate) struct Servers {
    ice: BTreeSet<Endpoint>,
    tcp: BTreeSet<Endpoint>,
    native: BTreeSet<Endpoint>,
}

impl Servers {
    pub(crate) fn parse(frame: &Value) -> Self {
        fn list(data: &Value) -> &[Value] {
            data.as_array().map(Vec::as_slice).unwrap_or_default()
        }
        let ice = list(&frame["iceServers"])
            .iter()
            .flat_map(|entry| list(&entry["urls"]))
            .filter_map(|url| Endpoint::parse(url.as_str()?.strip_prefix("stun:")?))
            .take(MAX_ENDPOINTS)
            .collect();
        let tcp = list(&frame["tcpPunch"]["servers"])
            .iter()
            .filter_map(|server| {
                Endpoint::new(
                    server["host"].as_str()?,
                    server["port"].as_u64()?.try_into().ok()?,
                )
            })
            .take(2)
            .collect();
        let native = list(&frame["nativeTraversal"]["stunServers"])
            .iter()
            .filter_map(|entry| Endpoint::parse(entry.as_str()?))
            .take(MAX_ENDPOINTS)
            .collect();
        Self { ice, tcp, native }
    }

    pub(crate) fn extend(&mut self, other: &Self) {
        self.ice.extend(other.ice.iter().cloned());
        self.tcp.extend(other.tcp.iter().cloned());
        self.native.extend(other.native.iter().cloned());
    }

    /// Older coordinators only supply discovery addresses during pairing. Stay on the selected cloud.
    pub(super) fn legacy(cloud: Option<&str>) -> Option<Self> {
        let url = Url::parse(cloud?).ok()?;
        let default = Url::parse(crate::models::DEFAULT_CLOUD_BASE_URL).ok()?;
        let host = if url.host() == default.host() {
            CLOUD_STUN
        } else {
            url.host_str()?.trim_matches(['[', ']'])
        };
        let endpoint = Endpoint::new(host, DEFAULT_PORT)?;
        Some(Self {
            ice: BTreeSet::from([endpoint.clone()]),
            tcp: BTreeSet::from([endpoint.clone()]),
            native: BTreeSet::from([endpoint]),
        })
    }

    pub(super) fn targets(&self, settings: &Settings) -> BTreeSet<(Endpoint, Protocol)> {
        let paths = settings.paths();
        let mut targets = BTreeSet::new();
        for (servers, protocol, enabled) in [
            (&self.ice, Protocol::Udp, paths.web_rtc),
            (&self.tcp, Protocol::Tcp, paths.native_tcp),
            (&self.native, Protocol::Udp, paths.easy_tier),
            (&self.native, Protocol::Tcp, paths.easy_tier),
        ] {
            if enabled && settings.probes(protocol) {
                targets.extend(
                    servers
                        .iter()
                        .take(MAX_ENDPOINTS)
                        .cloned()
                        .map(|server| (server, protocol)),
                );
            }
        }
        targets
    }
}
