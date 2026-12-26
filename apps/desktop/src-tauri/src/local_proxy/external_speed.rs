//! The account toolbar owns the saved policy. The legacy Codex overlay can only
//! override a forced tier for the current login, never opt a user out of following.
use super::{parse_proxy_service_tier_name, ExternalSpeedError, Paths, ProxyServiceTier};
use serde::{Deserialize, Serialize};
use std::{
    fs, io,
    sync::{Mutex, RwLock},
};

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum ExternalProxySpeed {
    Follow,
    #[serde(untagged)]
    Force(ProxyServiceTier),
}

impl ExternalProxySpeed {
    pub(super) const NORMAL: Self = Self::Force(ProxyServiceTier::Default);

    pub(super) fn override_tier(self) -> Option<ProxyServiceTier> {
        match self {
            Self::Follow => None,
            Self::Force(tier) => Some(tier),
        }
    }

    pub(super) fn is_fast(self) -> bool {
        matches!(
            self,
            Self::Force(ProxyServiceTier::Priority | ProxyServiceTier::Ultrafast)
        )
    }

    fn as_str(self) -> &'static str {
        match self {
            Self::Follow => "follow",
            Self::Force(tier) => tier.as_str(),
        }
    }
}

struct SpeedState {
    saved: ExternalProxySpeed,
    renderer: Option<ProxyServiceTier>,
}

static SPEED: RwLock<SpeedState> = RwLock::new(SpeedState {
    saved: ExternalProxySpeed::NORMAL,
    renderer: None,
});
// Serialize file changes and startup without making request workers wait for disk I/O.
static SETTINGS: Mutex<()> = Mutex::new(());
const FILE_NAME: &str = "local-proxy-service-tier.json";

pub(super) fn current() -> ExternalProxySpeed {
    let speed = SPEED.read().unwrap_or_else(|error| error.into_inner());
    speed
        .renderer
        .map(ExternalProxySpeed::Force)
        .unwrap_or(speed.saved)
}

pub(crate) fn proxy_service_tier_name() -> &'static str {
    current().as_str()
}

pub(super) fn select(saved: ExternalProxySpeed) {
    let mut speed = SPEED.write().unwrap_or_else(|error| error.into_inner());
    *speed = SpeedState {
        saved,
        renderer: None,
    };
}

pub(super) fn restore(paths: &Paths) -> Result<(), ExternalSpeedError> {
    let _guard = SETTINGS.lock().map_err(|_| ExternalSpeedError::Settings)?;
    let saved = match fs::read(paths.state_file.with_file_name(FILE_NAME)) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(|_| ExternalSpeedError::Settings)?,
        Err(error) if error.kind() == io::ErrorKind::NotFound => ExternalProxySpeed::NORMAL,
        Err(_) => return Err(ExternalSpeedError::Settings),
    };
    select(saved);
    Ok(())
}

pub(super) fn save(paths: &Paths, choice: ExternalProxySpeed) -> Result<(), ExternalSpeedError> {
    let _guard = SETTINGS.lock().map_err(|_| ExternalSpeedError::Save)?;
    let path = paths.state_file.with_file_name(FILE_NAME);
    crate::storage::write_json_atomic(&path, &choice.as_str().into())
        .map_err(|_| ExternalSpeedError::Save)?;
    select(choice);
    Ok(())
}

pub(crate) fn set_proxy_service_tier_by_name(value: &str) -> bool {
    let Ok(tier) = parse_proxy_service_tier_name(Some(value)) else {
        return false;
    };
    let mut speed = SPEED.write().unwrap_or_else(|error| error.into_inner());
    if speed.saved == ExternalProxySpeed::Follow {
        return false;
    }
    speed.renderer = Some(tier);
    true
}

pub(super) fn update_proxy_service_tier_for_openai_auth(account_id: Option<&str>) -> bool {
    if account_id.is_none() {
        return false;
    }
    let mut speed = SPEED.write().unwrap_or_else(|error| error.into_inner());
    speed
        .renderer
        .take()
        .is_some_and(|tier| Some(tier) != speed.saved.override_tier())
}
