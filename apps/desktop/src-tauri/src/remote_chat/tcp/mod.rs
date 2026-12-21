//! Bounded TCP hole-punch sockets, restricted to destinations authorized by native chat signaling.
mod authority;
mod client;
#[cfg(test)]
mod client_tests;
mod commands;
mod discovery;
pub(crate) mod hosted;
mod network;
mod service;
#[cfg(test)]
mod tests;

pub(crate) use authority::Authority;
pub(super) use authority::TraversalGrant;
pub(super) use client::ClientSession;
pub(crate) use commands::*;
use std::{collections::HashMap, sync::Arc};
use tokio::sync::Mutex;

#[derive(Debug, thiserror::Error)]
pub(crate) enum Error {
    #[error("invalid TCP path request")]
    Invalid,
    #[error("TCP path is not authorized")]
    Denied,
    #[error("TCP path is closed")]
    Closed,
    #[error("TCP network unavailable")]
    Network(#[from] std::io::Error),
}
type Result<T> = std::result::Result<T, Error>;

#[derive(Default)]
pub(crate) struct State {
    settings: Option<super::p2p::Store>,
    pub authority: Arc<Authority>,
    pub client_authority: Arc<Authority>,
    groups: Mutex<HashMap<String, Arc<service::Group>>>,
}

impl State {
    pub(super) fn discovery_servers(&self) -> Result<Option<super::p2p::Servers>> {
        let mut servers = self.authority.discovery()?;
        if let Some(client) = self.client_authority.discovery()? {
            servers.get_or_insert_with(Default::default).extend(&client);
        }
        Ok(servers)
    }

    pub(super) fn with_settings(settings: super::p2p::Store) -> Self {
        Self {
            settings: Some(settings),
            ..Self::default()
        }
    }

    pub(super) async fn local_addresses(&self, group_id: Option<String>) -> Result<Vec<String>> {
        if let Some(id) = group_id {
            return self.group(&id).await?.addresses().await;
        }
        // Older WebViews did not include the group ID.
        service::local_addresses(self.sources().await?.hosts.as_deref()).await
    }
}
