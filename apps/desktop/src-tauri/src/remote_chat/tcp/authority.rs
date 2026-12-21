use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{collections::HashMap, net::IpAddr, sync::RwLock};
use tokio::sync::watch;

use super::{Error, Result};
use crate::remote_chat::p2p::Servers;

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
pub(crate) struct Address {
    pub host: String,
    pub port: u16,
}

impl Address {
    pub fn valid_peer(&self) -> bool {
        self.port >= 1024
            && self.host.parse::<IpAddr>().is_ok_and(|ip| match ip {
                IpAddr::V4(ip) => {
                    !ip.is_loopback()
                        && !ip.is_link_local()
                        && !ip.is_multicast()
                        && !ip.is_unspecified()
                        && ip.octets()[0] < 224
                        && ip.octets()[0] != 0
                }
                IpAddr::V6(ip) => {
                    matches!(ip.segments()[0] & 0xe000, 0x2000)
                        || ip.segments()[0] & 0xfe00 == 0xfc00
                }
            })
    }
}

#[derive(Clone)]
pub(super) struct Grant {
    pub agent_hub: bool,
    discovery: Servers,
    pub owner: Option<String>,
    pub servers: Vec<Address>,
    pub peers: Vec<Address>,
    pub generation: u64,
    pub expires: u64,
    pub revoked: watch::Sender<bool>,
    pub native: Option<csw_chat_connectivity::Config>,
}

impl Grant {
    /// Older coordinators may only provide ICE servers. Retaining those endpoints
    /// must not give a WebView any additional native socket permissions.
    pub(super) fn has_native_paths(&self) -> bool {
        !self.servers.is_empty() || self.native.is_some()
    }
}

pub(crate) struct TraversalGrant {
    pub config: csw_chat_connectivity::Config,
    pub agent_hub: bool,
}

#[derive(Default)]
pub(crate) struct Authority {
    pub(super) grants: RwLock<HashMap<String, Grant>>,
    registered: RwLock<Option<Servers>>,
}

impl Authority {
    pub(crate) fn require_owner(&self, session: &str, owner: &str) -> Result<()> {
        let grants = self.grants.read().map_err(|_| Error::Closed)?;
        grants
            .get(session)
            .filter(|grant| {
                grant.has_native_paths()
                    && grant.owner.as_deref() == Some(owner)
                    && grant.expires > super::super::sessions::now_ms()
                    && !*grant.revoked.borrow()
            })
            .map(|_| ())
            .ok_or(Error::Denied)
    }

    #[cfg(test)]
    pub(crate) fn has_client_session(&self, id: &str) -> bool {
        self.grants
            .read()
            .unwrap()
            .get(id)
            .is_some_and(|grant| grant.owner.is_some())
    }

    /// Only the authenticated native signaling worker may grant network destinations.
    pub fn receive(&self, message: &Value) -> Result<()> {
        if message["type"] == "registered" {
            *self.registered.write().map_err(|_| Error::Closed)? = message
                .get("p2pDiscovery")
                .filter(|data| data.is_object())
                .map(Servers::parse);
            return Ok(());
        }
        let Some(id) = message["sessionId"].as_str() else {
            return Ok(());
        };
        if message["type"] == "peer-close" {
            return self.remove(id);
        }
        let mut grants = self.grants.write().map_err(|_| Error::Closed)?;
        if message["type"] == "peer-open" {
            let Some(grant) = parse_grant(message)? else {
                return Ok(());
            };
            if let Some(previous) = grants.insert(id.into(), grant) {
                previous.revoked.send_replace(true);
            }
        } else if let Some(grant) = grants.get_mut(id) {
            if message["type"] == "resumed" {
                grant.expires = message["expiresAt"].as_u64().ok_or(Error::Invalid)?;
                if let Some(native) = &mut grant.native {
                    native.expires_at = grant.expires;
                }
            } else if message["type"] == "signal" && message["payload"]["kind"] == "tcp" {
                update_peers(grant, &message["payload"])?;
            }
        }
        Ok(())
    }

    pub fn remove(&self, id: &str) -> Result<()> {
        if let Some(grant) = self.grants.write().map_err(|_| Error::Closed)?.remove(id) {
            grant.revoked.send_replace(true);
        }
        Ok(())
    }

    pub fn clear(&self) -> Result<()> {
        *self.registered.write().map_err(|_| Error::Closed)? = None;
        for (_, grant) in self.grants.write().map_err(|_| Error::Closed)?.drain() {
            grant.revoked.send_replace(true);
        }
        Ok(())
    }

    /// Only use discovery services supplied by authenticated signaling, never peer addresses.
    pub(super) fn discovery(&self) -> Result<Option<Servers>> {
        let mut servers = self.registered.read().map_err(|_| Error::Closed)?.clone();
        let now = super::super::sessions::now_ms();
        let grants = self.grants.read().map_err(|_| Error::Closed)?;
        for grant in grants.values() {
            if grant.agent_hub && grant.expires > now && !*grant.revoked.borrow() {
                servers
                    .get_or_insert_with(Servers::default)
                    .extend(&grant.discovery);
            }
        }
        Ok(servers)
    }

    pub(crate) fn native_config(&self, id: &str) -> Result<TraversalGrant> {
        self.native_config_owned(id, None)
    }

    pub(crate) fn native_config_owned(
        &self,
        id: &str,
        owner: Option<&str>,
    ) -> Result<TraversalGrant> {
        self.grants
            .read()
            .map_err(|_| Error::Closed)?
            .get(id)
            .filter(|grant| {
                grant.expires > super::super::sessions::now_ms()
                    && !*grant.revoked.borrow()
                    && owner.is_none_or(|owner| grant.owner.as_deref() == Some(owner))
            })
            .and_then(|grant| {
                grant.native.clone().map(|config| TraversalGrant {
                    config,
                    agent_hub: grant.agent_hub,
                })
            })
            .ok_or(Error::Denied)
    }

    pub(super) fn grant(&self, id: &str, generation: u64) -> Result<Grant> {
        let grants = self.grants.read().map_err(|_| Error::Closed)?;
        let grant = grants
            .get(id)
            .filter(|grant| {
                grant.has_native_paths()
                    && grant.expires > super::super::sessions::now_ms()
                    && generation >= grant.generation
                    && (grant.owner.is_some() || generation <= grant.generation.saturating_add(1))
            })
            .ok_or(Error::Denied)?;
        Ok(grant.clone())
    }

    pub(super) fn allows(&self, id: &str, generation: u64, address: &Address) -> Result<()> {
        let grant = self.grant(id, generation)?;
        if grant.servers.contains(address)
            || (grant.generation == generation && grant.peers.contains(address))
        {
            Ok(())
        } else {
            Err(Error::Denied)
        }
    }
}

pub(super) fn parse_grant(message: &Value) -> Result<Option<Grant>> {
    let discovery = Servers::parse(message);
    let discovery_only =
        !message["tcpPunch"].is_object() && !message["nativeTraversal"].is_object();
    if discovery_only && (discovery == Servers::default() || !message["expiresAt"].is_u64()) {
        return Ok(None);
    }
    let servers: Vec<Address> = if message["tcpPunch"].is_object() {
        serde_json::from_value(message["tcpPunch"]["servers"].clone())
            .map_err(|_| Error::Invalid)?
    } else {
        Vec::new()
    };
    if (!discovery_only && servers.is_empty() && !message["nativeTraversal"].is_object())
        || servers.len() > 2
        || servers.iter().any(|server| {
            server.port < 1024
                || server.host.is_empty()
                || server.host.len() > 253
                || server
                    .host
                    .chars()
                    .any(|c| !(c.is_ascii_alphanumeric() || "-.:".contains(c)))
        })
    {
        return Err(Error::Invalid);
    }
    let native = if message["nativeTraversal"].is_object() {
        let mut value = message["nativeTraversal"].clone();
        value["sessionId"] = message["sessionId"].clone();
        value["desktop"] = Value::Bool(true);
        value["expiresAt"] = message["expiresAt"].clone();
        let config: csw_chat_connectivity::Config =
            serde_json::from_value(value).map_err(|_| Error::Invalid)?;
        config.validate().map_err(|_| Error::Invalid)?;
        Some(config)
    } else {
        None
    };
    Ok(Some(Grant {
        discovery,
        // The coordinator marks both sides of an assistance session.
        agent_hub: message["assistanceId"].as_str().is_none_or(str::is_empty),
        owner: None,
        servers,
        peers: Vec::new(),
        generation: 0,
        expires: message["expiresAt"].as_u64().ok_or(Error::Invalid)?,
        revoked: watch::channel(false).0,
        native,
    }))
}

pub(super) fn update_peers(grant: &mut Grant, signal: &Value) -> Result<()> {
    if !grant.has_native_paths() {
        return Ok(());
    }
    let generation = signal["generation"].as_u64().unwrap_or(0);
    if generation < grant.generation {
        return Ok(());
    }
    let peers: Vec<Address> =
        serde_json::from_value(signal["addresses"].clone()).map_err(|_| Error::Invalid)?;
    if peers.len() > 6 || peers.iter().any(|address| !address.valid_peer()) {
        return Err(Error::Invalid);
    }
    grant.generation = generation;
    grant.peers = peers;
    Ok(())
}
