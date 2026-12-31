//! Codex's built-in OpenAI provider sends its own ChatGPT bearer instead of the
//! local provider token. Keep it out of session capture and every upstream client.
use super::*;
use crate::codex_config::OFFICIAL_PROXY_PREFIX;
use zeroize::Zeroizing;

/// Both identities must be ChatGPT accounts. Third-party secondary routes
/// (including a quota fallback that has not yet taken over) use the alias.
pub(crate) fn eligible(paths: &Paths, state: &ManagerStateFile) -> bool {
    login_auth(paths, state).is_some()
}

fn login_auth<'a>(paths: &Paths, state: &'a ManagerStateFile) -> Option<(&'a str, Value)> {
    let active = state.active_account_id.as_deref()?;
    let login = state.local_proxy_openai_auth_account_id.as_deref()?;
    let third_party_image = [&state.image_input_target, &state.image_output_target]
        .into_iter()
        .any(|target| matches!(target, Some(ImageModelTarget::Provider { .. })));
    if state.active_provider_id.is_some()
        || state.active_provider_group.is_some()
        || state.auto_switch_provider_id.is_some()
        || third_party_image
    {
        return None;
    }
    if active != login && !oauth(&read_json(&managed_auth_path(paths, active)).ok()?) {
        return None;
    }
    let auth = read_json(&managed_auth_path(paths, login)).ok()?;
    oauth(&auth).then_some((login, auth))
}

fn oauth(auth: &Value) -> bool {
    !is_agent_identity_auth(auth)
        && auth
            .get("auth_mode")
            .and_then(Value::as_str)
            .is_none_or(|mode| mode.eq_ignore_ascii_case("chatgpt"))
        && validate_auth(auth).is_ok()
        && auth
            .get("OPENAI_API_KEY")
            .and_then(Value::as_str)
            .is_none_or(str::is_empty)
}

pub(super) fn path(url: &str) -> Option<&str> {
    url.strip_prefix(OFFICIAL_PROXY_PREFIX)
        .filter(|path| path.starts_with("/v1/"))
}

/// A target may change *after* authorization, including during a quota retry.
pub(super) fn permits(url: &str, target: &ActiveTarget) -> bool {
    path(url).is_none() || matches!(target, ActiveTarget::Official { .. })
}

pub(super) struct Login {
    bearer: Option<Zeroizing<String>>,
}

impl Login {
    pub(super) fn extract(url: &str, headers: &mut Vec<(String, String)>) -> Option<Self> {
        path(url)?;
        let mut bearer = None;
        let mut conflict = false;
        headers.retain(|(name, value)| {
            match name.to_ascii_lowercase().as_str() {
                "authorization" => {
                    let Some((scheme, token)) = value.trim().split_once(' ') else {
                        conflict = true;
                        return false;
                    };
                    conflict |= bearer.is_some() || !scheme.eq_ignore_ascii_case("bearer");
                    bearer = Some(Zeroizing::new(token.trim().to_string()));
                }
                "x-api-key" | "openai-api-key" | "api-key" => conflict = true,
                key => return !client_credential_header(key),
            }
            false
        });
        Some(Self {
            bearer: if conflict { None } else { bearer },
        })
    }

    pub(super) fn authorize<R: Runtime>(
        &self,
        app: &tauri::AppHandle<R>,
        loopback: bool,
    ) -> Result<Option<String>, Box<UpstreamPayload>> {
        let forbidden = || Box::new(error_payload(403, "official_proxy_unavailable"));
        let unauthorized = || Box::new(error_payload(401, "invalid_api_key"));
        if !loopback {
            return Err(forbidden());
        }
        let token = self
            .bearer
            .as_ref()
            .filter(|s| !s.is_empty())
            .ok_or_else(unauthorized)?;
        let paths = resolve_paths(app).map_err(|_| forbidden())?;
        let state = try_read_state(&paths).map_err(|_| forbidden())?;
        if !state.local_proxy_enabled {
            return Err(forbidden());
        }
        let (account, auth) = login_auth(&paths, &state).ok_or_else(forbidden)?;
        let matches = |auth: &Value| {
            token_string(auth, "access_token")
                .is_some_and(|expected| api_keys_equal(expected, token))
        };
        if !matches(&auth) {
            // Codex can refresh its file before the manager refreshes the stored copy.
            providers::preserve_refreshed_auth(&paths, account);
            if !read_json(&managed_auth_path(&paths, account))
                .is_ok_and(|auth| oauth(&auth) && matches(&auth))
            {
                return Err(unauthorized());
            }
        }
        Ok(None)
    }
}
