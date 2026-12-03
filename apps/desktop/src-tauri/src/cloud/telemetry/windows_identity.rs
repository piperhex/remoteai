use super::{read_installation_file, write_new_installation, InstallationState};
use std::{fs, io, path::Path};
use uuid::Uuid;
use winreg::{
    enums::{HKEY_CURRENT_USER_LOCAL_SETTINGS, KEY_QUERY_VALUE, KEY_SET_VALUE},
    RegKey,
};

const DESKTOP_IDENTIFIER: &str = "dev.codex.switch";
#[cfg(not(test))]
const REGISTRY_KEY: &str = r"Software\Remote AI\Telemetry";
const DEVICE_ID: &str = "DeviceId";

pub(super) fn load(path: &Path, identifier: &str) -> Result<InstallationState, String> {
    // Isolated app profiles (including standalone test harnesses) own only their local file.
    if identifier.eq_ignore_ascii_case(DESKTOP_IDENTIFIER) {
        #[cfg(test)]
        return Err("Device identity tests require an isolated application identifier".into());
        #[cfg(not(test))]
        return load_from(path, Some(REGISTRY_KEY));
    }
    load_from(path, None)
}

fn load_from(path: &Path, registry_key: Option<&str>) -> Result<InstallationState, String> {
    // Keep concurrent startup and activity workers (including other processes) on the same ID.
    let _guard = lock_installation(path).map_err(|err| err.to_string())?;
    let state = read_installation_file(path).map_err(|err| err.to_string())?;
    let Some(registry_key) = registry_key else {
        return match state {
            Some(state) => Ok(state),
            None => write_new_installation(path, Uuid::new_v4().to_string()),
        };
    };
    let root = RegKey::predef(HKEY_CURRENT_USER_LOCAL_SETTINGS);
    let (key, _) = root
        .create_subkey_with_flags(registry_key, KEY_QUERY_VALUE | KEY_SET_VALUE)
        .map_err(|err| err.to_string())?;
    let id = resolve_device_id(&key, state.as_ref()).map_err(|err| err.to_string())?;
    if let Some(state) = state.filter(|state| state.device_id.eq_ignore_ascii_case(&id)) {
        return Ok(state);
    }
    // Report registration again after a reinstall or when a restored file belongs to a different ID.
    write_new_installation(path, id)
}

fn lock_installation(path: &Path) -> io::Result<fs::File> {
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir)?;
    }
    let file = fs::File::options()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(path.with_extension("lock"))?;
    file.lock()?;
    Ok(file)
}

fn resolve_device_id(key: &RegKey, state: Option<&InstallationState>) -> io::Result<String> {
    match key.get_value::<String, _>(DEVICE_ID) {
        Ok(id) if Uuid::parse_str(&id).is_ok() => return Ok(id),
        Ok(_) => {}
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(error) => return Err(error),
    }
    // Migrate an already registered installation before generating an ID for a new one.
    let id = state
        .map(|state| state.device_id.clone())
        .unwrap_or_else(|| Uuid::new_v4().to_string());
    key.set_value(DEVICE_ID, &id)?;
    Ok(id)
}

#[cfg(test)]
mod tests;
