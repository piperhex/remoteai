use super::{Authority, Error, Grant, Result};
use serde_json::Value;
use std::sync::Arc;

/// A signaling worker owns only its PC-client grants, independently of the local host's peers.
pub(crate) struct ClientSession {
    authority: Arc<Authority>,
    owner: String,
    session: Option<String>,
}

impl ClientSession {
    pub fn new(authority: Arc<Authority>, owner: String) -> Self {
        Self {
            authority,
            owner,
            session: None,
        }
    }

    /// Validate and install native permissions before delivering a frame to the WebView.
    pub fn receive(&mut self, message: &Value) -> Result<()> {
        let Some(id) = message["sessionId"].as_str() else {
            return Ok(());
        };
        if matches!(message["type"].as_str(), Some("paired" | "resumed")) {
            if self.session.as_deref().is_some_and(|session| session != id) {
                return Err(Error::Denied);
            }
            self.paired(message, id)?;
            self.session = Some(id.to_owned());
            return Ok(());
        }
        if self.session.as_deref() != Some(id) {
            return Err(Error::Denied);
        }
        if message["type"] == "peer-close" {
            let mut grants = self.authority.grants.write().map_err(|_| Error::Closed)?;
            if grants
                .get(id)
                .is_some_and(|grant| grant.owner.as_deref() == Some(&self.owner))
            {
                grants.remove(id);
            }
        }
        Ok(())
    }

    fn paired(&self, message: &Value, id: &str) -> Result<()> {
        let mut grants = self.authority.grants.write().map_err(|_| Error::Closed)?;
        if self.session.is_some()
            && grants
                .get(id)
                .is_some_and(|grant| grant.owner.as_deref() != Some(&self.owner))
        {
            return Err(Error::Denied);
        }
        if message["type"] == "resumed" {
            if let Some(grant) = grants.get_mut(id) {
                grant.renew(message)?;
                grant.owner = Some(self.owner.clone());
                return Ok(());
            }
        }
        if let Some(grant) = Grant::parse(message, Some(self.owner.clone()))? {
            grants.insert(id.to_owned(), grant);
        } else {
            grants.remove(id);
        }
        Ok(())
    }
}

impl Drop for ClientSession {
    fn drop(&mut self) {
        match self.authority.grants.write() {
            Ok(mut grants) => grants.retain(|_, grant| grant.owner.as_deref() != Some(&self.owner)),
            Err(error) => eprintln!("Traversal grant cleanup: {error}"),
        }
    }
}
