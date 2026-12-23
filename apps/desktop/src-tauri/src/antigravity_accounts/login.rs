mod loopback;

use super::{client, oauth_settings::OAuthClient, store, Error, Result};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{Arc, Mutex, OnceLock},
    time::{Duration, Instant},
};
use zeroize::Zeroizing;

const TTL: Duration = Duration::from_secs(600);
const MAX_PENDING: usize = 8;
static SESSIONS: OnceLock<Mutex<HashMap<String, Arc<Mutex<Session>>>>> = OnceLock::new();

struct Session {
    oauth: Arc<OAuthClient>,
    root: PathBuf,
    state: String,
    redirect: String,
    verifier: Option<Zeroizing<String>>,
    expected: Option<String>,
    started: Instant,
    cancelled: bool,
}

impl Session {
    fn cancel(&mut self) {
        self.cancelled = true;
        self.verifier = None;
    }
}

fn sessions() -> &'static Mutex<HashMap<String, Arc<Mutex<Session>>>> {
    SESSIONS.get_or_init(Mutex::default)
}

fn find(root: &Path, id: &str) -> Result<Arc<Mutex<Session>>> {
    let session = sessions()
        .lock()
        .map_err(|_| Error::Busy)?
        .get(id)
        .cloned()
        .ok_or(Error::Expired)?;
    {
        let value = session.lock().map_err(|_| Error::Busy)?;
        if value.root != root || value.cancelled || value.started.elapsed() >= TTL {
            return Err(Error::Expired);
        }
    }
    Ok(session)
}

pub(super) fn authorization(
    state: &str,
    verifier: &str,
    client_id: &str,
    redirect: &str,
) -> Result<String> {
    let mut url = url::Url::parse("https://accounts.google.com/o/oauth2/v2/auth")
        .map_err(|_| Error::Invalid)?;
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
    url.query_pairs_mut().extend_pairs([
        ("client_id", client_id),
        ("redirect_uri", redirect),
        ("response_type", "code"),
        ("scope", client::SCOPES),
        ("state", state),
        ("code_challenge", &challenge),
        ("code_challenge_method", "S256"),
        ("access_type", "offline"),
        ("prompt", "consent"),
        ("include_granted_scopes", "true"),
    ]);
    Ok(url.into())
}

pub(super) fn start(
    root: &Path,
    expected: Option<String>,
    oauth: Arc<OAuthClient>,
) -> Result<Value> {
    if let Some(id) = &expected {
        store::read(root, id)?;
    }
    let state = URL_SAFE_NO_PAD.encode(rand::random::<[u8; 32]>());
    let verifier = Zeroizing::new(URL_SAFE_NO_PAD.encode(rand::random::<[u8; 32]>()));
    let (server, redirect) = match loopback::bind() {
        Some((server, uri)) => (Some(server), uri),
        None => (None, client::REDIRECT.to_owned()),
    };
    let url = authorization(&state, &verifier, &oauth.client_id, &redirect)?;
    let id = uuid::Uuid::new_v4().simple().to_string();
    let mut map = sessions().lock().map_err(|_| Error::Busy)?;
    map.retain(|_, session| {
        session
            .lock()
            .is_ok_and(|value| !value.cancelled && value.started.elapsed() < TTL)
    });
    if map.len() >= MAX_PENDING {
        return Err(Error::Busy);
    }
    let session = Arc::new(Mutex::new(Session {
        redirect,
        oauth,
        root: root.into(),
        state,
        verifier: Some(verifier),
        expected,
        started: Instant::now(),
        cancelled: false,
    }));
    if let Some(server) = server {
        loopback::serve(server, Arc::downgrade(&session)).map_err(|_| Error::Busy)?;
    }
    map.insert(id.clone(), session);
    Ok(json!({"loginId": id, "authorizationUrl": url}))
}

pub(super) fn callback(input: &str, expected_state: &str, redirect: &str) -> Result<String> {
    if input.len() > 16 * 1024 {
        return Err(Error::Invalid);
    }
    let url = url::Url::parse(input.trim()).map_err(|_| Error::Invalid)?;
    if &url[..url::Position::AfterPath] != redirect || url.fragment().is_some() {
        return Err(Error::Invalid);
    }
    let pairs = url.query_pairs().collect::<Vec<_>>();
    let unique = |name: &str| -> Result<String> {
        let mut values = pairs.iter().filter(|(key, _)| key == name);
        let (_, value) = values.next().ok_or(Error::Invalid)?;
        if values.next().is_some() || value.trim().is_empty() {
            return Err(Error::Invalid);
        }
        Ok(value.to_string())
    };
    if unique("state")? != expected_state {
        return Err(Error::State);
    }
    if pairs.iter().any(|(key, _)| key == "error") {
        // Only an unambiguous OAuth error can end the pending browser flow.
        if pairs.iter().any(|(key, _)| key == "code") {
            return Err(Error::Invalid);
        }
        unique("error")?;
        return Err(Error::SignedOut);
    }
    unique("code")
}

pub(super) fn submit(root: &Path, id: &str, input: &str) -> Result<String> {
    let session = find(root, id)?;
    let (code, verifier, expected, oauth, redirect) = {
        let mut value = session.lock().map_err(|_| Error::Busy)?;
        let code = callback(input, &value.state, &value.redirect)?;
        (
            code,
            value.verifier.take().ok_or(Error::Expired)?,
            value.expected.clone(),
            Arc::clone(&value.oauth),
            value.redirect.clone(),
        )
    };
    let (subject, email, mut credentials) = client::exchange(&code, &verifier, &redirect, &oauth)?;
    let credits = client::discover(&mut credentials)?;
    let mut catalog = client::catalog(&credentials)?;
    catalog.usage.credits = credits;
    let mut value = session.lock().map_err(|_| Error::Busy)?;
    if value.cancelled || value.started.elapsed() >= TTL {
        return Err(Error::Expired);
    }
    let result = store::save_login(
        root,
        store::Login {
            subject,
            email,
            credentials,
            catalog,
            expected,
        },
    );
    value.cancelled = true;
    result
}

pub(super) fn cancel(root: &Path, id: &str) -> Result<()> {
    let session = find(root, id)?;
    session.lock().map_err(|_| Error::Busy)?.cancel();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn expired_authorization_rejects_submit_before_network_access() {
        let root = tempfile::tempdir().unwrap();
        let status = start(
            root.path(),
            None,
            crate::antigravity_accounts::tests::oauth(),
        )
        .unwrap();
        let id = status["loginId"].as_str().unwrap();
        find(root.path(), id).unwrap().lock().unwrap().started = Instant::now() - TTL;
        assert!(matches!(
            submit(root.path(), id, "ignored"),
            Err(Error::Expired)
        ));
    }
}
