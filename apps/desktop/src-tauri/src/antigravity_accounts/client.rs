//! Protocol references: Wei-Shaw/sub2api, internal/pkg/antigravity (c6167a25).
use super::{oauth_settings::OAuthClient, quota, Error, Result};
use reqwest::blocking::{Client, Response};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{io::Read, time::Duration};

pub(crate) const BASE_URL: &str = "https://cloudcode-pa.googleapis.com";
pub(crate) const DAILY_URL: &str = "https://daily-cloudcode-pa.googleapis.com";
pub(crate) const USER_AGENT: &str = "antigravity/hub/2.23.0 windows/amd64";
pub(super) const REDIRECT: &str = "http://localhost:8085/callback";
pub(super) const SCOPES: &str = concat!(
    "https://www.googleapis.com/auth/cloud-platform ",
    "https://www.googleapis.com/auth/userinfo.email ",
    "https://www.googleapis.com/auth/userinfo.profile ",
    "https://www.googleapis.com/auth/cclog ",
    "https://www.googleapis.com/auth/experimentsandconfigs"
);
const MAX_RESPONSE: u64 = 4 * 1024 * 1024;

#[derive(Clone, Serialize, Deserialize)]
pub(crate) struct Credentials {
    pub access_token: String,
    pub refresh_token: String,
    pub expires_at: i64,
    pub project: String,
    pub tier: String,
}

impl Credentials {
    pub(crate) fn endpoint(&self) -> &'static str {
        #[cfg(test)]
        if let Some(url) = super::tests::TEST_ENDPOINT.get() {
            return url;
        }
        if self.tier.starts_with("g1-pro-") || self.tier.starts_with("g1-ultra-") {
            DAILY_URL
        } else {
            BASE_URL
        }
    }
}

fn http() -> Result<Client> {
    crate::system_proxy::apply(Client::builder())
        .timeout(Duration::from_secs(30))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| Error::Network)
}

fn decode(response: Response) -> Result<Value> {
    if !response.status().is_success() {
        return Err(if response.status().as_u16() == 401 {
            Error::SignedOut
        } else {
            Error::Network
        });
    }
    let mut bytes = Vec::new();
    response
        .take(MAX_RESPONSE + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| Error::Network)?;
    if bytes.len() as u64 > MAX_RESPONSE {
        return Err(Error::Network);
    }
    serde_json::from_slice(&bytes).map_err(|_| Error::Network)
}

fn token(oauth: &OAuthClient, fields: &[(&str, &str)]) -> Result<Value> {
    let mut form = vec![
        ("client_id", oauth.client_id.as_str()),
        ("client_secret", oauth.client_secret.as_str()),
    ];
    form.extend_from_slice(fields);
    let response = http()?
        .post("https://oauth2.googleapis.com/token")
        .form(&form)
        .send()
        .map_err(|_| Error::Network)?;
    if response.status().as_u16() == 400 {
        return Err(Error::SignedOut);
    }
    decode(response)
}

fn update_token(credentials: &mut Credentials, value: &Value) -> Result<()> {
    credentials.access_token = required(value, "access_token")?;
    if let Some(refresh) = value["refresh_token"]
        .as_str()
        .filter(|text| !text.is_empty())
    {
        credentials.refresh_token = refresh.into();
    }
    if credentials.refresh_token.is_empty() {
        return Err(Error::SignedOut);
    }
    let seconds = value["expires_in"]
        .as_i64()
        .filter(|seconds| *seconds > 0)
        .ok_or(Error::SignedOut)?;
    credentials.expires_at = chrono::Utc::now().timestamp().saturating_add(seconds);
    Ok(())
}

pub(super) fn exchange(
    code: &str,
    verifier: &str,
    redirect: &str,
    oauth: &OAuthClient,
) -> Result<(String, String, Credentials)> {
    let value = token(
        oauth,
        &[
            ("grant_type", "authorization_code"),
            ("code", code),
            ("code_verifier", verifier),
            ("redirect_uri", redirect),
        ],
    )?;
    let mut credentials = Credentials {
        access_token: String::new(),
        refresh_token: String::new(),
        expires_at: 0,
        project: String::new(),
        tier: String::new(),
    };
    update_token(&mut credentials, &value)?;
    let user = decode(
        http()?
            .get("https://www.googleapis.com/oauth2/v2/userinfo")
            .bearer_auth(&credentials.access_token)
            .send()
            .map_err(|_| Error::Network)?,
    )?;
    let subject = required(&user, "id")?;
    let email = required(&user, "email")?;
    if user["verified_email"] != true {
        return Err(Error::SignedOut);
    }
    Ok((subject, email, credentials))
}

pub(super) fn refresh(credentials: &mut Credentials, oauth: &OAuthClient) -> Result<()> {
    let value = token(
        oauth,
        &[
            ("grant_type", "refresh_token"),
            ("refresh_token", &credentials.refresh_token),
        ],
    )?;
    update_token(credentials, &value)
}

fn rpc(credentials: &Credentials, method: &str, body: &Value) -> Result<Value> {
    decode(
        http()?
            .post(format!("{}/v1internal:{method}", credentials.endpoint()))
            .bearer_auth(&credentials.access_token)
            .header("User-Agent", USER_AGENT)
            .json(body)
            .send()
            .map_err(|_| Error::Network)?,
    )
}

pub(super) fn project_id(value: &Value) -> Option<&str> {
    value
        .as_str()
        .or_else(|| value["id"].as_str())
        .filter(|text| !text.trim().is_empty())
}

pub(super) fn discover(credentials: &mut Credentials) -> Result<Vec<quota::Credit>> {
    let metadata = json!({"ideType":"ANTIGRAVITY", "ideName":"antigravity", "platform":"PLATFORM_UNSPECIFIED",
        "pluginType":"GEMINI", "ideVersion":"2.23.0"});
    let value = rpc(
        credentials,
        "loadCodeAssist",
        &json!({"metadata": metadata}),
    )?;
    credentials.tier = project_id(&value["paidTier"])
        .or_else(|| project_id(&value["currentTier"]))
        .unwrap_or("free-tier")
        .into();
    let credits = quota::credits(&value);
    if let Some(project) = project_id(&value["cloudaicompanionProject"]) {
        credentials.project = project.into();
        return Ok(credits);
    }
    let tier = value["allowedTiers"]
        .as_array()
        .and_then(|tiers| tiers.iter().find(|tier| tier["isDefault"] == true))
        .and_then(|tier| tier["id"].as_str())
        .ok_or(Error::Project)?;
    for _ in 0..5 {
        let result = rpc(
            credentials,
            "onboardUser",
            &json!({"tierId": tier, "metadata": metadata}),
        )?;
        if result["done"] == true {
            credentials.project = project_id(&result["response"]["cloudaicompanionProject"])
                .ok_or(Error::Project)?
                .into();
            return Ok(credits);
        }
        std::thread::sleep(Duration::from_secs(2));
    }
    Err(Error::Project)
}

pub(super) fn catalog(credentials: &Credentials) -> Result<quota::Catalog> {
    let project = json!({"project": credentials.project});
    let models = rpc(credentials, "fetchAvailableModels", &project)?;
    let mut catalog = quota::catalog(&models)?;
    // Some accounts only expose per-model quotas. The optional summary must not prevent sign-in.
    if let Ok(summary) = rpc(credentials, "retrieveUserQuotaSummary", &project) {
        catalog.usage.windows = quota::windows(&summary);
    }
    Ok(catalog)
}

fn required(value: &Value, field: &str) -> Result<String> {
    value[field]
        .as_str()
        .filter(|text| !text.trim().is_empty())
        .map(str::to_owned)
        .ok_or(Error::SignedOut)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn refresh_preserves_or_rotates_refresh_token_and_validates_expiry() {
        let mut credentials = Credentials {
            access_token: "old".into(),
            refresh_token: "refresh".into(),
            expires_at: 0,
            project: "project".into(),
            tier: "free-tier".into(),
        };
        let before = chrono::Utc::now().timestamp();
        update_token(
            &mut credentials,
            &json!({"access_token":"new","expires_in":3600}),
        )
        .unwrap();
        assert_eq!(credentials.refresh_token, "refresh");
        assert!(credentials.expires_at >= before + 3600);
        assert_eq!(credentials.project, "project");
        update_token(
            &mut credentials,
            &json!({"access_token":"next","refresh_token":"rotated","expires_in":3600}),
        )
        .unwrap();
        assert_eq!(credentials.refresh_token, "rotated");
        for value in [
            json!({"expires_in":3600}),
            json!({"access_token":"x","expires_in":0}),
        ] {
            assert!(update_token(&mut credentials, &value).is_err());
        }
        credentials.refresh_token.clear();
        assert!(update_token(
            &mut credentials,
            &json!({"access_token":"x","expires_in":3600})
        )
        .is_err());
    }
}
