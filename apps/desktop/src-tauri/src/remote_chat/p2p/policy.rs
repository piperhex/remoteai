use super::{Error, Result};
use crate::native_rtc::{IpFamily as Family, RtcFilter};
use csw_chat_connectivity::{CandidatePolicy, LocalCandidate};
use serde::{Deserialize, Serialize};
use std::{collections::BTreeMap, net::IpAddr};

const MAX_ADDRESS_RULES: usize = 1024;

#[derive(Clone, Copy, Default, Debug, PartialEq, Eq, PartialOrd, Ord, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Protocol {
    #[default]
    All,
    Tcp,
    Udp,
}

impl Protocol {
    pub(super) fn allows(self, protocol: Protocol) -> bool {
        self == Self::All || self == protocol
    }
}

impl Family {
    pub(super) fn allows(self, ip: IpAddr) -> bool {
        self == Self::All || (self == Self::Ipv6) == ip.is_ipv6()
    }
}

#[derive(Clone, Copy, Default, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
struct AddressRule {
    excluded: bool,
    protocol: Protocol,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Method {
    WebRtc,
    NativeTcp,
    EasyTier,
}

/// No preference, including a missing field after an upgrade, enables every path.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Settings {
    protocol: Protocol,
    family: Family,
    web_rtc: bool,
    native_tcp: bool,
    easy_tier: bool,
    addresses: BTreeMap<IpAddr, AddressRule>,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            protocol: Protocol::All,
            family: Family::All,
            web_rtc: true,
            native_tcp: true,
            easy_tier: true,
            addresses: BTreeMap::new(),
        }
    }
}

/// Apply one edit to the latest saved settings so two viewers cannot overwrite unrelated edits.
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum Change {
    Protocol { protocol: Protocol },
    Family { family: Family },
    Method { method: Method, enabled: bool },
    Exclude { ip: IpAddr, excluded: bool },
    Address { ip: IpAddr, protocol: Protocol },
    Forget { ip: IpAddr },
    Reset {},
}

/// Local path availability. Never add these settings to the coordinator's wire protocol.
#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Paths {
    pub family: Family,
    pub web_rtc: bool,
    pub native_tcp: bool,
    pub easy_tier: bool,
    pub blocked_tcp: Vec<IpAddr>,
}

/// Listener bindings are transport resources. Only hosts and verified mappings are peer candidates.
#[derive(Debug, Default, PartialEq, Eq)]
pub(crate) struct TcpSources {
    pub bind: Option<Vec<IpAddr>>,
    pub hosts: Option<Vec<IpAddr>>,
    pub blocked: Vec<IpAddr>,
}

pub(super) fn valid(ip: IpAddr) -> bool {
    ip == ip.to_canonical()
        && !ip.is_unspecified()
        && !ip.is_loopback()
        && !ip.is_multicast()
        && !matches!(ip, IpAddr::V4(v4) if !(1..224).contains(&v4.octets()[0]))
}

impl Settings {
    pub(super) fn probes(&self, protocol: Protocol) -> bool {
        self.protocol.allows(protocol)
            && (self.easy_tier
                || match protocol {
                    Protocol::Tcp => self.native_tcp,
                    Protocol::Udp => self.web_rtc,
                    Protocol::All => false,
                })
    }

    pub(super) fn validate(&self) -> Result<()> {
        if self.addresses.len() > MAX_ADDRESS_RULES || !self.addresses.keys().all(|ip| valid(*ip)) {
            return Err(Error::Invalid);
        }
        Ok(())
    }

    pub(super) fn apply(&mut self, change: Change) -> Result<()> {
        match change {
            Change::Protocol { protocol } => self.protocol = protocol,
            Change::Family { family } => self.family = family,
            Change::Method { method, enabled } => match method {
                Method::WebRtc => self.web_rtc = enabled,
                Method::NativeTcp => self.native_tcp = enabled,
                Method::EasyTier => self.easy_tier = enabled,
            },
            Change::Exclude { ip, excluded } => self.rule(ip)?.excluded = excluded,
            Change::Address { ip, protocol } => self.rule(ip)?.protocol = protocol,
            Change::Forget { ip } => {
                self.addresses.remove(&ip.to_canonical());
            }
            Change::Reset {} => *self = Self::default(),
        }
        self.addresses
            .retain(|_, rule| *rule != AddressRule::default());
        self.validate()
    }

    fn rule(&mut self, ip: IpAddr) -> Result<&mut AddressRule> {
        let ip = ip.to_canonical();
        if !valid(ip) {
            return Err(Error::Invalid);
        }
        Ok(self.addresses.entry(ip).or_default())
    }

    fn blocked(&self, protocol: Protocol) -> Vec<IpAddr> {
        self.addresses
            .iter()
            .filter(|(_, rule)| rule.excluded || !rule.protocol.allows(protocol))
            .map(|(ip, _)| *ip)
            .collect()
    }

    pub(super) fn paths(&self) -> Paths {
        Paths {
            family: self.family,
            web_rtc: self.web_rtc && self.protocol.allows(Protocol::Udp),
            native_tcp: self.native_tcp && self.protocol.allows(Protocol::Tcp),
            easy_tier: self.easy_tier,
            blocked_tcp: self.blocked(Protocol::Tcp),
        }
    }

    pub(crate) fn rtc_filter(&self) -> Result<RtcFilter> {
        if !self.paths().web_rtc {
            return Err(Error::Disabled);
        }
        Ok(RtcFilter {
            family: self.family,
            excluded: self.blocked(Protocol::Udp),
        })
    }

    fn bindings(&self, protocol: Protocol, candidates: &[LocalCandidate]) -> Option<Vec<IpAddr>> {
        if !self.protocol.allows(protocol) {
            return Some(Vec::new());
        }
        if self.blocked(protocol).is_empty() && self.family == Family::All {
            return None;
        }
        Some(
            candidates
                .iter()
                .filter(|c| !c.ice_only && self.family.allows(c.ip))
                .map(|c| c.ip)
                .collect(),
        )
    }

    fn sources(&self, protocol: Protocol, candidates: &[LocalCandidate]) -> Option<Vec<IpAddr>> {
        let mut ips = self.bindings(protocol, candidates)?;
        let blocked = self.blocked(protocol);
        ips.retain(|ip| !blocked.contains(ip));
        Some(ips)
    }

    pub(crate) fn tcp_sources(&self) -> Result<TcpSources> {
        if !self.paths().native_tcp {
            return Err(Error::Disabled);
        }
        let candidates = self.interfaces()?;
        Ok(TcpSources {
            bind: self.bindings(Protocol::Tcp, &candidates),
            hosts: self.sources(Protocol::Tcp, &candidates),
            blocked: self.blocked(Protocol::Tcp),
        })
    }

    pub(crate) fn traversal(&self) -> Result<CandidatePolicy> {
        if !self.easy_tier {
            return Err(Error::Disabled);
        }
        let candidates = self.interfaces()?;
        Ok(CandidatePolicy {
            tcp: self.bindings(Protocol::Tcp, &candidates),
            udp: self.bindings(Protocol::Udp, &candidates),
            blocked_tcp: self.blocked(Protocol::Tcp),
            blocked_udp: self.blocked(Protocol::Udp),
        })
    }

    fn interfaces(&self) -> Result<Vec<LocalCandidate>> {
        if self.addresses.is_empty() && self.family == Family::All {
            return Ok(Vec::new());
        }
        csw_chat_connectivity::local_candidates().map_err(|_| Error::Unavailable)
    }
}

#[cfg(test)]
mod tests;
