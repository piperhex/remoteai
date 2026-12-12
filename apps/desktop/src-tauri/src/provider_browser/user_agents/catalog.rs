use super::{BrowserError, Identity, Profile, Result, CHROME, SYSTEM};
use serde::{Deserialize, Serialize};
use std::{collections::HashSet, path::PathBuf, sync::Mutex};
use tauri::{AppHandle, Manager};

const CACHE_VERSION: u8 = 2;

#[derive(Clone, Deserialize, PartialEq, Serialize)]
pub(super) struct Cache {
    #[serde(default)]
    version: u8,
    pub base: String,
    #[serde(default)]
    pub owner: Option<String>,
    pub selected: String,
    #[serde(skip)]
    pub profiles: Vec<Profile>,
    #[serde(skip)]
    pending: bool,
}

#[derive(Default)]
struct Memory(Mutex<Option<(uuid::Uuid, Vec<Profile>)>>);

impl Cache {
    pub fn active(&self) -> Option<&Profile> {
        self.profiles.iter().find(|p| p.id == self.selected)
    }
    pub fn identity(&self) -> Identity {
        if self.selected == CHROME {
            return Identity::Chrome;
        }
        self.active()
            .map_or(Identity::System, |p| Identity::Custom {
                desktop: p.desktop.clone(),
                mobile: p.mobile.clone(),
                environment: Box::new(p.environment.clone()),
            })
    }
    pub fn select(&mut self, id: &str) -> Result<()> {
        if id != CHROME && id != SYSTEM && !self.profiles.iter().any(|p| p.id == id) {
            return Err(BrowserError::Invalid);
        }
        self.selected = id.into();
        Ok(())
    }
    pub fn refresh(&mut self, app: &AppHandle) -> Result<()> {
        #[derive(Deserialize)]
        struct Response {
            profiles: Vec<Profile>,
        }
        let mut session =
            crate::cloud::browser_profile_session(app).map_err(|_| BrowserError::Unavailable)?;
        let generation = session
            .generation()
            .map_err(|_| BrowserError::Unavailable)?;
        if session.owner != self.owner || session.base != self.base {
            return Err(BrowserError::Unavailable);
        }
        let bytes = session.read(app).map_err(|_| BrowserError::Unavailable)?;
        let profiles = serde_json::from_slice::<Response>(&bytes)
            .map_err(|_| BrowserError::Invalid)?
            .profiles;
        let mut ids = HashSet::new();
        if profiles.len() > 50 || !profiles.iter().all(|p| p.valid() && ids.insert(&p.id)) {
            return Err(BrowserError::Invalid);
        }
        let state = app.state::<Memory>();
        let mut memory = state.0.lock().map_err(|_| BrowserError::Unavailable)?;
        let current =
            crate::cloud::browser_profile_session(app).map_err(|_| BrowserError::Unavailable)?;
        if current.generation().ok() != Some(generation) {
            return Err(BrowserError::Unavailable);
        }
        *memory = Some((generation, profiles.clone()));
        self.profiles = profiles;
        self.pending = false;
        if self.selected != CHROME && self.active().is_none() {
            self.selected = SYSTEM.into();
        }
        Ok(())
    }
}

fn initial_selection(saved: Option<Cache>, base: &str, owner: Option<&str>) -> String {
    let Some(cache) = saved.filter(|c| c.version <= CACHE_VERSION && c.base == base) else {
        return CHROME.into();
    };
    // Built-in choices are device preferences. Managed profiles still require the matching account.
    if cache.selected == CHROME || cache.selected == SYSTEM {
        return cache.selected;
    }
    if owner.is_some() && (owner == cache.owner.as_deref() || cache.version < 2) {
        return cache.selected;
    }
    SYSTEM.into()
}

pub(super) fn load(app: &AppHandle) -> Result<(PathBuf, Cache)> {
    let path = app
        .path()
        .app_data_dir()
        .map_err(|_| BrowserError::Unavailable)?
        .join("browser-user-agents.json");
    let session =
        crate::cloud::browser_profile_session(app).map_err(|_| BrowserError::Unavailable)?;
    let generation = session
        .generation()
        .map_err(|_| BrowserError::Unavailable)?;
    let saved = match std::fs::read(&path) {
        Ok(bytes) => serde_json::from_slice::<Cache>(&bytes).ok(),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(_) => return Err(BrowserError::Unavailable),
    };
    let selected = initial_selection(saved, &session.base, session.owner.as_deref());
    app.manage(Memory::default());
    let state = app.state::<Memory>();
    let mut memory = state.0.lock().map_err(|_| BrowserError::Unavailable)?;
    if memory.as_ref().is_some_and(|(id, _)| *id != generation) {
        *memory = None;
    }
    let profiles = memory
        .as_ref()
        .filter(|(id, _)| *id == generation && session.owner.is_some())
        .map(|(_, p)| p.clone());
    drop(memory);
    let needs_profiles = profiles.is_none() && selected != SYSTEM && selected != CHROME;
    let mut cache = Cache {
        version: CACHE_VERSION,
        base: session.base,
        owner: session.owner,
        selected,
        profiles: profiles.unwrap_or_default(),
        pending: needs_profiles,
    };
    if !cache.pending && cache.active().is_none() && cache.selected != CHROME {
        cache.selected = SYSTEM.into();
    }
    Ok((path, cache))
}

pub(super) fn current(app: &AppHandle) -> Result<Cache> {
    let (path, mut cache) = load(app)?;
    if cache.pending {
        cache.refresh(app)?;
        crate::storage::write_json_atomic(&path, &serde_json::json!(&cache))
            .map_err(|_| BrowserError::Unavailable)?;
    }
    Ok(cache)
}

#[cfg(test)]
mod tests {
    use super::*;

    const BASE: &str = "https://admin.example";
    const PROFILE: &str = "506a4a59-8cc2-4beb-957d-2b242d69fa90";

    fn saved(selected: &str) -> Option<Cache> {
        Some(
            serde_json::from_value(serde_json::json!({
                "version": 2, "base": BASE, "owner": "alice", "selected": selected
            }))
            .unwrap(),
        )
    }

    #[test]
    fn fresh_browser_uses_chrome_and_saved_builtin_choices_survive_login_changes() {
        for owner in [None, Some("alice"), Some("bob")] {
            assert_eq!(initial_selection(None, BASE, owner), CHROME);
            for choice in [SYSTEM, CHROME] {
                assert_eq!(initial_selection(saved(choice), BASE, owner), choice);
            }
        }
    }

    #[test]
    fn managed_preferences_stay_scoped_to_their_owner_and_server() {
        assert_eq!(
            initial_selection(saved(PROFILE), BASE, Some("alice")),
            PROFILE
        );
        assert_eq!(initial_selection(saved(PROFILE), BASE, Some("bob")), SYSTEM);
        assert_eq!(initial_selection(saved(PROFILE), BASE, None), SYSTEM);
        assert_eq!(
            initial_selection(saved(PROFILE), "https://other.example", Some("alice")),
            CHROME
        );
    }
}
