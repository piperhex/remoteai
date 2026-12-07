use super::*;
use std::io::Read;

/// Identifies a particular login, including when the same account signs in twice.
pub(crate) struct BrowserProfileSession {
    pub owner: Option<String>,
    pub base: String,
    settings: AppSettings,
    credentials: CloudCredentials,
}

pub(crate) fn browser_profile_session(
    app: &tauri::AppHandle,
) -> Result<BrowserProfileSession, String> {
    let (settings, credentials) = cloud_snapshot(app)?;
    let state = cloud_state(&settings, &credentials);
    let owner = if state.authenticated && !state.session_expired {
        state.user_id.or(state.user_email)
    } else {
        None
    };
    let base = state
        .base_url
        .unwrap_or_else(|| crate::models::DEFAULT_CLOUD_BASE_URL.into());
    Ok(BrowserProfileSession {
        base,
        owner,
        settings,
        credentials,
    })
}

impl BrowserProfileSession {
    pub fn generation(&self) -> Result<Uuid, String> {
        self.credentials
            .session
            .as_ref()
            .map(|s| s.epoch.browser_generation)
            .ok_or_else(|| SessionError::Changed.to_string())
    }

    pub fn read(&mut self, app: &tauri::AppHandle) -> Result<Vec<u8>, String> {
        if self.owner.is_none() {
            return Ok(br#"{"profiles":[]}"#.to_vec());
        }
        let response = cloud_request(
            app,
            &api_client()?,
            &mut self.settings,
            &mut self.credentials,
            Method::GET,
            "/browser-profiles",
            None,
        )?;
        if matches!(
            response.status(),
            StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN
        ) {
            return Ok(br#"{"profiles":[]}"#.to_vec());
        }
        let mut bytes = Vec::new();
        const LIMIT: u64 = 256 * 1024;
        response
            .error_for_status()?
            .take(LIMIT + 1)
            .read_to_end(&mut bytes)
            .map_err(|e| e.to_string())?;
        if bytes.len() as u64 > LIMIT {
            return Err("Invalid profile catalog".into());
        }
        ensure_cloud_session(app, &self.credentials)?;
        Ok(bytes)
    }
}

pub(crate) struct BrowserSessionChanged(pub Box<dyn Fn() + Send + Sync>);
