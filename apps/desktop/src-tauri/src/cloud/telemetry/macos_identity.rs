//! An ad-hoc signed update must be able to recover the same non-secret UUID without Keychain access.
use super::{lock_installation, read_installation_file, write_new_installation, InstallationState};
use remoteai_home::{Registry, IDENTIFIER};
use std::path::Path;
use uuid::Uuid;

pub(super) fn load(path: &Path, identifier: &str) -> Result<InstallationState, String> {
    // Standalone harnesses must never read or replace the signed-in user's identity.
    if identifier != IDENTIFIER {
        return load_from(path, None);
    }
    if cfg!(test) {
        return Err("Device identity tests require an isolated application identifier".into());
    }
    let registry = Registry::system().map_err(|error| error.to_string())?;
    load_from(path, Some(&registry))
}

fn load_from(path: &Path, registry: Option<&Registry>) -> Result<InstallationState, String> {
    let _guard = lock_installation(path).map_err(|error| error.to_string())?;
    let state = read_installation_file(path)
        .map_err(|error| error.to_string())?
        .filter(|state| state.platform == std::env::consts::OS);
    let previous = state
        .as_ref()
        .and_then(|state| Uuid::parse_str(&state.device_id).ok());
    let id = match registry {
        Some(registry) => registry
            .device_id(previous)
            .map_err(|error| error.to_string())?,
        None => previous.unwrap_or_else(Uuid::new_v4),
    };
    if let Some(state) = state.filter(|_| previous == Some(id)) {
        return Ok(state);
    }
    // Re-register after a reinstall or a restore from a different device, retaining our UUID.
    write_new_installation(path, id.to_string())
}

#[cfg(test)]
mod tests;
