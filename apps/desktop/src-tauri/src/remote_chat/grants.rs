//! Authorization for EasyTier and server-observed addresses comes only from authenticated chat signaling.
mod client;
#[cfg(test)]
mod tests;

use super::{p2p::Servers, sessions::now_ms};
pub(super) use client::ClientSession;
use csw_chat_connectivity::Config;
use serde_json::Value;
use std::{
    collections::HashMap,
    sync::{Arc, RwLock},
};

#[derive(Debug, thiserror::Error)]
pub(crate) enum Error {
    #[error("invalid traversal configuration")]
    Invalid,
    #[error("traversal is not authorized")]
    Denied,
    #[error("traversal grants unavailable")]
    Closed,
}
type Result<T> = std::result::Result<T, Error>;

#[derive(Default)]
pub(crate) struct State {
    pub authority: Arc<Authority>,
    pub client_authority: Arc<Authority>,
}

impl State {
    pub(super) fn discovery_servers(&self) -> Result<Option<Servers>> {
        let mut servers = self.authority.discovery()?;
        if let Some(client) = self.client_authority.discovery()? {
            servers.get_or_insert_with(Default::default).extend(&client);
        }
        Ok(servers)
    }
}

pub(super) struct TraversalGrant {
    pub config: Config,
    pub agent_hub: bool,
}

struct Grant {
    agent_hub: bool,
    discovery: Servers,
    owner: Option<String>,
    expires: u64,
    native: Option<Config>,
}

impl Grant {
    fn parse(message: &Value, owner: Option<String>) -> Result<Option<Self>> {
        let discovery = Servers::parse(message);
        let native = if message["nativeTraversal"].is_object() {
            let mut value = message["nativeTraversal"].clone();
            value["sessionId"] = message["sessionId"].clone();
            value["desktop"] = Value::Bool(owner.is_none());
            value["expiresAt"] = message["expiresAt"].clone();
            let config: Config = serde_json::from_value(value).map_err(|_| Error::Invalid)?;
            config.validate().map_err(|_| Error::Invalid)?;
            Some(config)
        } else {
            // ICE-only sessions can supply STUN addresses, but never grant native access.
            if discovery == Servers::default() || !message["expiresAt"].is_u64() {
                return Ok(None);
            }
            None
        };
        Ok(Some(Self {
            discovery,
            agent_hub: message["assistanceId"].as_str().is_none_or(str::is_empty),
            owner,
            expires: message["expiresAt"].as_u64().ok_or(Error::Invalid)?,
            native,
        }))
    }

    fn renew(&mut self, message: &Value) -> Result<()> {
        self.expires = message["expiresAt"].as_u64().ok_or(Error::Invalid)?;
        if let Some(native) = &mut self.native {
            native.expires_at = self.expires;
        }
        Ok(())
    }

    fn authorized(&self, owner: Option<&str>) -> bool {
        self.expires > now_ms()
            && self.native.is_some()
            && owner.is_none_or(|owner| self.owner.as_deref() == Some(owner))
    }
}

#[derive(Default)]
pub(crate) struct Authority {
    grants: RwLock<HashMap<String, Grant>>,
    registered: RwLock<Option<Servers>>,
}

impl Authority {
    pub(crate) fn require_owner(&self, session: &str, owner: &str) -> Result<()> {
        self.grants
            .read()
            .map_err(|_| Error::Closed)?
            .get(session)
            .filter(|grant| grant.authorized(Some(owner)))
            .map(|_| ())
            .ok_or(Error::Denied)
    }

    /// Only the authenticated signaling worker may install or renew a host grant.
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
        match message["type"].as_str() {
            Some("peer-close") => self.remove(id)?,
            Some("peer-open") => {
                let grant = Grant::parse(message, None)?;
                let mut grants = self.grants.write().map_err(|_| Error::Closed)?;
                if let Some(grant) = grant {
                    grants.insert(id.into(), grant);
                } else {
                    grants.remove(id);
                }
            }
            Some("resumed") => {
                if let Some(grant) = self.grants.write().map_err(|_| Error::Closed)?.get_mut(id) {
                    grant.renew(message)?;
                }
            }
            _ => {}
        }
        Ok(())
    }

    pub fn remove(&self, id: &str) -> Result<()> {
        self.grants.write().map_err(|_| Error::Closed)?.remove(id);
        Ok(())
    }

    pub fn clear(&self) -> Result<()> {
        *self.registered.write().map_err(|_| Error::Closed)? = None;
        self.grants.write().map_err(|_| Error::Closed)?.clear();
        Ok(())
    }

    fn discovery(&self) -> Result<Option<Servers>> {
        let mut servers = self.registered.read().map_err(|_| Error::Closed)?.clone();
        let now = now_ms();
        let grants = self.grants.read().map_err(|_| Error::Closed)?;
        for grant in grants.values() {
            if grant.agent_hub && grant.expires > now {
                servers
                    .get_or_insert_with(Servers::default)
                    .extend(&grant.discovery);
            }
        }
        Ok(servers)
    }

    pub(super) fn native_config(&self, id: &str) -> Result<TraversalGrant> {
        self.native_config_owned(id, None)
    }

    pub(super) fn native_config_owned(
        &self,
        id: &str,
        owner: Option<&str>,
    ) -> Result<TraversalGrant> {
        self.grants
            .read()
            .map_err(|_| Error::Closed)?
            .get(id)
            .filter(|grant| grant.authorized(owner))
            .and_then(|grant| {
                grant.native.clone().map(|config| TraversalGrant {
                    config,
                    agent_hub: grant.agent_hub,
                })
            })
            .ok_or(Error::Denied)
    }
}
