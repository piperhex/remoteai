use super::{client, oauth_settings::OAuthClient, quota, vault, Credentials, Error, Result};
use crate::models::ProviderProfile;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};

// Request workers serialize refresh and deletion so a late refresh cannot resurrect a deleted account.
static MUTATION: Mutex<()> = Mutex::new(());
const FILE: &str = "antigravity.json";

#[derive(Serialize, Deserialize)]
pub(super) struct Profile {
    id: String,
    subject: String,
    email: String,
    tier: String,
    models: Vec<String>,
    #[serde(default)]
    usage: quota::Usage,
    updated_at: String,
    oauth: Value,
}

pub(super) struct Login {
    pub subject: String,
    pub email: String,
    pub credentials: Credentials,
    pub catalog: quota::Catalog,
    pub expected: Option<String>,
}

pub(crate) fn is_id(id: &str) -> bool {
    id.strip_prefix("antigravity_").is_some_and(|suffix| {
        suffix.len() == 32 && suffix.bytes().all(|byte| byte.is_ascii_hexdigit())
    })
}

fn path(root: &Path, id: &str) -> Result<PathBuf> {
    if !is_id(id) {
        return Err(Error::Invalid);
    }
    Ok(root.join("accounts").join(id).join(FILE))
}

pub(super) fn read(root: &Path, id: &str) -> Result<Profile> {
    let bytes = fs::read(path(root, id)?).map_err(|_| Error::SignedOut)?;
    let profile: Profile = serde_json::from_slice(&bytes).map_err(|_| Error::Storage)?;
    if profile.id != id || profile.models.is_empty() {
        return Err(Error::Storage);
    }
    Ok(profile)
}

fn save(root: &Path, profile: &Profile) -> Result<()> {
    let path = path(root, &profile.id)?;
    let parent = path.parent().ok_or(Error::Storage)?;
    fs::create_dir_all(parent).map_err(|_| Error::Storage)?;
    let mut temporary = tempfile::NamedTempFile::new_in(parent).map_err(|_| Error::Storage)?;
    serde_json::to_writer_pretty(&mut temporary, profile).map_err(|_| Error::Storage)?;
    temporary.flush().map_err(|_| Error::Storage)?;
    temporary.as_file().sync_all().map_err(|_| Error::Storage)?;
    crate::storage::replace_file(temporary.path(), &path).map_err(|_| Error::Storage)
}

pub(super) fn save_login(root: &Path, login: Login) -> Result<String> {
    let _guard = MUTATION.lock().map_err(|_| Error::Busy)?;
    let hash = Sha256::digest(login.subject.as_bytes());
    let id = format!(
        "antigravity_{}",
        hash[..16]
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect::<String>()
    );
    if login
        .expected
        .as_deref()
        .is_some_and(|expected| expected != id)
    {
        return Err(Error::State);
    }
    let profile = Profile {
        oauth: vault::seal(&id, &login.credentials)?,
        id: id.clone(),
        subject: login.subject,
        email: login.email,
        tier: login.credentials.tier,
        models: login.catalog.models,
        usage: login.catalog.usage,
        updated_at: chrono::Utc::now().to_rfc3339(),
    };
    save(root, &profile)?;
    Ok(id)
}

fn profiles(root: &Path) -> Result<Vec<Profile>> {
    let directory = root.join("accounts");
    if !directory.exists() {
        return Ok(Vec::new());
    }
    let mut results = Vec::new();
    for entry in fs::read_dir(directory).map_err(|_| Error::Storage)? {
        let entry = entry.map_err(|_| Error::Storage)?;
        let id = entry.file_name().to_string_lossy().into_owned();
        if is_id(&id) && entry.path().join(FILE).is_file() {
            results.push(read(root, &id)?);
        }
    }
    results.sort_by(|a, b| a.email.cmp(&b.email));
    Ok(results)
}

pub(super) fn list(
    root: &Path,
    active_id: Option<&str>,
    proxy_running: Option<bool>,
) -> Result<Value> {
    Ok(Value::Array(
        profiles(root)?
            .iter()
            .map(|profile| {
                let mut account = json!({
                    "id": profile.id, "email": profile.email, "plan": profile.tier,
                    "models": profile.models, "usage": profile.usage, "updatedAt": profile.updated_at,
                });
                if let Some(running) = proxy_running {
                    account["active"] = Value::Bool(active_id == Some(profile.id.as_str()));
                    account["proxyRunning"] = Value::Bool(running);
                }
                account
            })
            .collect(),
    ))
}

fn root(paths: &crate::storage::Paths) -> Result<&Path> {
    paths.accounts.parent().ok_or(Error::Storage)
}

/// A virtual Provider exposes a model catalog without putting tokens into Provider exports or sync.
fn as_provider(profile: Profile) -> Result<ProviderProfile> {
    let (models, efforts) = super::models::catalog(&profile.models);
    serde_json::from_value(
        json!({"id": profile.id, "kind":"custom", "name":format!("Antigravity · {}", profile.email),
            "baseUrl":client::BASE_URL, "apiKey":"", "model": models[0], "models":models,
            "modelReasoningEfforts": efforts,
            "apiFormat":"geminiGenerateContent", "modelSelectionControlledByCodex":true,
            "imageInputModels":models, "imageInputModelsConfigured":true,
        }),
    )
    .map_err(|_| Error::Storage)
}

pub(crate) fn provider(
    paths: &crate::storage::Paths,
    id: &str,
) -> std::result::Result<ProviderProfile, String> {
    managed_provider(paths, id).map_err(|error| error.to_string())
}

pub(super) fn managed_provider(paths: &crate::storage::Paths, id: &str) -> Result<ProviderProfile> {
    as_provider(read(root(paths)?, id)?)
}

/// Both the legacy wire IDs and the names displayed by the current picker.
pub(crate) fn catalog_names(root: &Path, id: &str) -> Result<std::collections::HashSet<String>> {
    let ids = read(root, id)?.models;
    let (public, _) = super::models::catalog(&ids);
    Ok(ids.into_iter().chain(public).collect())
}

pub(crate) fn providers(
    paths: &crate::storage::Paths,
) -> std::result::Result<Vec<ProviderProfile>, String> {
    root(paths)
        .and_then(profiles)
        .and_then(|items| items.into_iter().map(as_provider).collect())
        .map_err(|error| error.to_string())
}

pub(super) fn credentials(
    root: &Path,
    id: &str,
    rejected_token: Option<&str>,
    oauth: impl FnOnce() -> Result<Arc<OAuthClient>>,
) -> Result<Credentials> {
    let _guard = MUTATION.lock().map_err(|_| Error::Busy)?;
    let mut profile = read(root, id)?;
    let mut credentials = vault::open(id, &profile.oauth)?;
    if credentials.expires_at <= chrono::Utc::now().timestamp() + 300
        || rejected_token.is_some_and(|token| token == credentials.access_token)
    {
        client::refresh(&mut credentials, &*oauth()?)?;
        profile.oauth = vault::seal(id, &credentials)?;
        save(root, &profile)?;
    }
    Ok(credentials)
}

pub(super) fn refresh(root: &Path, id: &str, oauth: &OAuthClient) -> Result<()> {
    let (mut credentials, revision) = {
        let _guard = MUTATION.lock().map_err(|_| Error::Busy)?;
        let mut profile = read(root, id)?;
        let mut credentials = vault::open(id, &profile.oauth)?;
        client::refresh(&mut credentials, oauth)?;
        // Save rotated tokens even if a later quota request fails.
        profile.oauth = vault::seal(id, &credentials)?;
        save(root, &profile)?;
        (credentials, profile.updated_at)
    };
    let credits = client::discover(&mut credentials)?;
    let mut catalog = client::catalog(&credentials)?;
    let _guard = MUTATION.lock().map_err(|_| Error::Busy)?;
    let mut profile = read(root, id)?;
    if profile.updated_at != revision {
        return Err(Error::Busy);
    }
    // A proxy request may have renewed the credentials during discovery.
    let mut current = vault::open(id, &profile.oauth)?;
    current.project = credentials.project;
    current.tier.clone_from(&credentials.tier);
    profile.oauth = vault::seal(id, &current)?;
    profile.tier = credentials.tier;
    catalog.usage.credits = credits;
    profile.models = catalog.models;
    profile.usage = catalog.usage;
    profile.updated_at = chrono::Utc::now().to_rfc3339();
    save(root, &profile)
}

pub(super) fn delete(root: &Path, id: &str) -> Result<()> {
    let _guard = MUTATION.lock().map_err(|_| Error::Busy)?;
    fs::remove_file(path(root, id)?).map_err(|_| Error::Storage)
}
