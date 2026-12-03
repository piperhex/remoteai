use super::{protocol::project_key, Error, Registry, Result};
use serde_json::Value;
use std::{
    collections::HashMap,
    sync::{Arc, Mutex, Weak},
};

#[derive(Clone, Eq, Hash, PartialEq)]
pub(super) struct Key {
    owner: Option<String>,
    project: String,
    directory: String,
    name: String,
}

impl Key {
    pub(super) fn new(owner: Option<String>, project: &str, directory: &str, name: &str) -> Self {
        Self {
            owner,
            project: project_key(project),
            directory: project_key(directory),
            name: name.into(),
        }
    }
}

/// Only simultaneous starts of the same package script wait for one another.
#[derive(Default)]
pub(super) struct Starts(Mutex<HashMap<Key, Weak<Mutex<()>>>>);

impl Registry {
    pub(super) fn open_script_once(
        &self,
        key: Option<&Key>,
        start: impl FnOnce() -> Result<Value>,
    ) -> Result<Value> {
        let Some(key) = key else {
            return start();
        };
        let gate = self.script_gate(key)?;
        let _guard = gate.lock().map_err(|_| Error::Closed)?;
        if let Some(session) = self.running_script(key)? {
            return Ok(session);
        }
        start()
    }

    pub(super) fn script_gate(&self, key: &Key) -> Result<Arc<Mutex<()>>> {
        let mut starts = self.scripts.0.lock().map_err(|_| Error::Closed)?;
        starts.retain(|_, gate| gate.strong_count() != 0);
        if let Some(gate) = starts.get(key).and_then(Weak::upgrade) {
            return Ok(gate);
        }
        let gate = Arc::new(Mutex::new(()));
        starts.insert(key.clone(), Arc::downgrade(&gate));
        Ok(gate)
    }

    fn running_script(&self, key: &Key) -> Result<Option<Value>> {
        let owners = self.owners.lock().map_err(|_| Error::Closed)?;
        Ok(owners
            .get(&key.owner)
            .and_then(|owner| {
                owner.sessions.iter().find(|session| {
                    session.script.as_ref() == Some(key) && !session.output.exited()
                })
            })
            .map(|session| session.info.clone()))
    }
}
