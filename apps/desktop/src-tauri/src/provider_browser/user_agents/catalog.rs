use super::{BrowserError, Identity, Profile, Result, CHROME, SYSTEM};
use serde::{Deserialize, Serialize};
use std::{collections::HashSet, io::Read, path::PathBuf, time::Duration};
use tauri::{AppHandle, Manager};

#[derive(Clone, Deserialize, Serialize)]
pub(super) struct Cache {
    base: String,
    pub selected: String,
    pub profiles: Vec<Profile>,
}

fn valid(profiles: &[Profile]) -> bool {
    let mut ids = HashSet::new();
    profiles.len() <= 50 && profiles.iter().all(|p| p.valid() && ids.insert(&p.id))
}

impl Cache {
    pub fn identity(&self) -> Identity {
        if self.selected == SYSTEM {
            return Identity::System;
        }
        self.profiles
            .iter()
            .find(|p| p.id == self.selected)
            .map_or(Identity::Chrome, |p| Identity::Custom {
                desktop: p.desktop.clone(),
                mobile: p.mobile.clone(),
            })
    }
    pub fn select(&mut self, id: &str) -> Result<()> {
        if id != CHROME && id != SYSTEM && !self.profiles.iter().any(|p| p.id == id) {
            return Err(BrowserError::Invalid);
        }
        self.selected = id.into();
        Ok(())
    }
    pub fn refresh(&mut self) -> bool {
        let Ok(profiles) = fetch(&self.base) else {
            return false;
        };
        self.profiles = profiles;
        if self.selected != SYSTEM && !self.profiles.iter().any(|p| p.id == self.selected) {
            self.selected = CHROME.into();
        }
        true
    }
}

pub(super) fn load(app: &AppHandle) -> Result<(PathBuf, Cache)> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|_| BrowserError::Unavailable)?;
    let path = dir.join("browser-user-agents.json");
    let settings = crate::storage::app_settings_path(app).map_err(|_| BrowserError::Unavailable)?;
    let base = crate::storage::read_base_app_settings(&settings)
        .cloud_base_url
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| crate::models::DEFAULT_CLOUD_BASE_URL.into())
        .trim_end_matches('/')
        .to_owned();
    let cache = match std::fs::read(&path) {
        Ok(bytes) => serde_json::from_slice::<Cache>(&bytes)
            .ok()
            .filter(|c| c.base == base && valid(&c.profiles)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(_) => return Err(BrowserError::Unavailable),
    };
    Ok((
        path,
        cache.unwrap_or_else(|| Cache {
            base,
            selected: CHROME.into(),
            profiles: vec![],
        }),
    ))
}

fn fetch(base: &str) -> Result<Vec<Profile>> {
    #[derive(Deserialize)]
    struct Response {
        profiles: Vec<Profile>,
    }
    const MAX_BYTES: u64 = 256 * 1024;
    let url =
        url::Url::parse(&format!("{base}/browser-agents")).map_err(|_| BrowserError::Invalid)?;
    if !matches!(url.scheme(), "https" | "http") || url.host_str().is_none() {
        return Err(BrowserError::Invalid);
    }
    let response = reqwest::blocking::Client::builder()
        .timeout(Duration::from_secs(4))
        .build()
        .and_then(|client| client.get(url).send())
        .and_then(|result| result.error_for_status())
        .map_err(|_| BrowserError::Unavailable)?;
    let mut bytes = Vec::new();
    response
        .take(MAX_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| BrowserError::Unavailable)?;
    if bytes.len() as u64 > MAX_BYTES {
        return Err(BrowserError::Invalid);
    }
    let result: Response = serde_json::from_slice(&bytes).map_err(|_| BrowserError::Invalid)?;
    if !valid(&result.profiles) {
        return Err(BrowserError::Invalid);
    }
    Ok(result.profiles)
}
