//! Explicit credentials are scoped to one normalized URL in one checkout.
//! Secrets never go in remotes, command-line arguments, project settings or IPC replies.
use super::{
    super::{output, remotes, repository, run},
    ssh, GitError, ProjectJobs, Reply, Result, AUTH, INVALID,
};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    path::{Path, PathBuf},
    process::Command,
};
use zeroize::{Zeroize, Zeroizing};

const STORAGE: GitError = GitError::Sync("client.gitProject.saveError");
const MAX_SECRET: usize = 8192;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(in super::super) struct Connection {
    url: String,
    identity: Identity,
    fingerprint: Option<String>,
}

#[derive(Deserialize, Serialize)]
#[serde(
    tag = "method",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Identity {
    System,
    Https {
        username: String,
        secret: String,
    },
    Ssh {
        key_path: String,
        passphrase: String,
    },
    Account {
        session: String,
    },
}

impl Drop for Identity {
    fn drop(&mut self) {
        match self {
            Self::Https { secret, .. } => secret.zeroize(),
            Self::Ssh { passphrase, .. } => passphrase.zeroize(),
            Self::Account { session } => session.zeroize(),
            Self::System => {}
        }
    }
}

pub(super) fn validate_secret(value: &str) -> Result<()> {
    if value.is_empty() || value.len() > MAX_SECRET || value.chars().any(char::is_control) {
        return Err(AUTH);
    }
    Ok(())
}

impl ProjectJobs {
    pub(super) fn resolve(&self, mut connection: Connection) -> Result<Connection> {
        connection.validate()?;
        if let Identity::Account { session } = &connection.identity {
            let (username, secret) = self.credentials(session, &connection.url)?;
            connection.identity = Identity::Https { username, secret };
            connection.validate()?;
        }
        Ok(connection)
    }
}

impl Connection {
    pub(super) fn url(&self) -> &str {
        &self.url
    }

    pub(super) fn validate(&self) -> Result<()> {
        remotes::validate_url(&self.url)?;
        let https = self.url.starts_with("https://");
        if self.url.contains('=')
            || (https && self.fingerprint.is_some())
            || self
                .fingerprint
                .as_ref()
                .is_some_and(|value| value.len() > 60 || value.chars().any(char::is_control))
        {
            return Err(INVALID);
        }
        match &self.identity {
            Identity::System => Ok(()),
            Identity::Account { session } if https && session.len() == 36 => Ok(()),
            Identity::Https { username, secret } if https => {
                if username.is_empty()
                    || username.len() > 256
                    || username.contains(':')
                    || username.chars().any(char::is_control)
                {
                    return Err(AUTH);
                }
                validate_secret(secret)
            }
            Identity::Ssh {
                key_path,
                passphrase,
            } if !https => {
                if !key_path.is_empty() {
                    ssh::key_file(key_path)?;
                }
                if !passphrase.is_empty() {
                    validate_secret(passphrase)?;
                }
                Ok(())
            }
            _ => Err(INVALID),
        }
    }

    pub(super) fn configure(&self, git: &mut Command) -> Result<()> {
        git.env_remove("GIT_ASKPASS")
            .env_remove("SSH_ASKPASS")
            .env("GCM_INTERACTIVE", "never")
            .env("GIT_TRACE", "0")
            .env("GIT_TRACE_CURL", "0")
            .env("GIT_TRACE_REDACT", "1")
            .env_remove("GIT_CURL_VERBOSE");
        match &self.identity {
            Identity::System if self.url.starts_with("https://") => Ok(()),
            Identity::System => ssh::configure(git, "", "", self.fingerprint.as_deref()),
            Identity::Ssh {
                key_path,
                passphrase,
            } => ssh::configure(git, key_path, passphrase, self.fingerprint.as_deref()),
            Identity::Https { username, secret } => {
                let basic = Zeroizing::new(format!("{username}:{secret}"));
                let header = Zeroizing::new(format!(
                    "Authorization: Basic {}",
                    STANDARD.encode(basic.as_bytes())
                ));
                git.args([
                    "-c",
                    "credential.helper=",
                    "-c",
                    "http.followRedirects=false",
                    "-c",
                    "http.extraHeader=",
                    "-c",
                    "http.sslVerify=true",
                ])
                .env("REMOTEAI_GIT_AUTHORIZATION", header.as_str())
                .arg(format!(
                    "--config-env=http.{}.extraHeader=REMOTEAI_GIT_AUTHORIZATION",
                    self.url
                ));
                Ok(())
            }
            Identity::Account { .. } => Err(AUTH),
        }
    }

    pub(super) fn save(&self, root: &Path) -> Result<()> {
        if matches!(self.identity, Identity::System) {
            return Ok(());
        }
        let key = key(root, &self.url);
        let bytes = Zeroizing::new(serde_json::to_string(&self.identity).map_err(|_| STORAGE)?);
        let marker = marker(&key);
        if run(root, &["config", "--local", "--bool", "--get", &marker])?
            .stdout
            .trim_ascii()
            == b"true"
        {
            return vault::write(&key, &bytes);
        }
        vault::write(&key, &bytes)?;
        if !run(root, &["config", "--local", &marker, "true"])
            .is_ok_and(|result| result.status.success())
        {
            vault::remove(&key)?;
            return Err(STORAGE);
        }
        Ok(())
    }
}

fn key(root: &Path, url: &str) -> String {
    let input = format!("{}\0{url}", root.to_string_lossy());
    format!("{:x}", Sha256::digest(input.as_bytes()))
}

fn marker(key: &str) -> String {
    format!("remoteai.{key}.login")
}

pub(super) fn matching_remote(cwd: &str, remote: &str, url: &str) -> Result<PathBuf> {
    remotes::validate_url(url)?;
    let root = repository(&crate::codex_gui::git::directory(cwd)?)?;
    if remote.is_empty()
        || remote.starts_with('-')
        || remote.len() > 200
        || output(&root, &["remote", "get-url", "--all", "--", remote])? != url
    {
        return Err(GitError::Changed);
    }
    Ok(root)
}

pub(super) fn forget(cwd: &str, remote: &str, url: &str) -> Result<Reply> {
    let root = matching_remote(cwd, remote, url)?;
    let key = key(&root, url);
    vault::remove(&key)?;
    let result = run(&root, &["config", "--local", "--unset-all", &marker(&key)])?;
    if !result.status.success() && result.status.code() != Some(5) {
        return Err(STORAGE);
    }
    Ok(Reply::Verified)
}

/// Do not consult the keychain for ordinary checkouts. Re-resolve both fetch and
/// push targets before every operation so a changed remote does not inherit a login.
pub(in crate::codex_gui::git::tool) fn use_saved(
    git: &mut Command,
    root: &Path,
    remote: &str,
    push: bool,
) -> Result<()> {
    let mut args = vec!["remote", "get-url"];
    if push {
        args.push("--push");
    }
    args.extend(["--all", "--", remote]);
    let Ok(url) = output(root, &args) else {
        return Ok(());
    };
    if remotes::validate_url(&url).is_err() {
        return Ok(());
    }
    let key = key(root, &url);
    let enabled = run(
        root,
        &["config", "--local", "--bool", "--get", &marker(&key)],
    )?;
    if enabled.stdout.trim_ascii() != b"true" {
        return Ok(());
    }
    let raw = vault::read(&key)?;
    let identity = serde_json::from_str(&raw).map_err(|_| STORAGE)?;
    let login = Connection {
        url,
        identity,
        fingerprint: None,
    };
    login.validate()?;
    login.configure(git)
}

#[cfg(not(test))]
use native_vault as vault;

mod native_vault {
    use super::*;
    fn entry(key: &str) -> Result<keyring::Entry> {
        keyring::Entry::new("remoteai.git-project.v1", key).map_err(|_| STORAGE)
    }
    pub(super) fn write(key: &str, value: &str) -> Result<()> {
        entry(key)?.set_password(value).map_err(|_| STORAGE)
    }
    pub(super) fn read(key: &str) -> Result<Zeroizing<String>> {
        entry(key)?
            .get_password()
            .map(Zeroizing::new)
            .map_err(|_| STORAGE)
    }
    pub(super) fn remove(key: &str) -> Result<()> {
        match entry(key)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(_) => Err(STORAGE),
        }
    }

    #[cfg(test)]
    #[test]
    #[ignore = "uses a temporary random entry in the current user's platform credential store"]
    fn ephemeral_native_vault_entry() {
        let id = uuid::Uuid::new_v4().to_string();
        let value = Zeroizing::new(uuid::Uuid::new_v4().to_string());
        write(&id, &value).unwrap();
        let saved = read(&id);
        remove(&id).unwrap();
        assert!(saved.is_ok_and(|saved| saved.as_str() == value.as_str()));
        assert!(matches!(
            entry(&id).unwrap().get_password(),
            Err(keyring::Error::NoEntry)
        ));
    }
}

#[cfg(test)]
mod vault {
    use super::*;
    use std::{cell::RefCell, collections::HashMap};
    thread_local! {
        static MEMORY: RefCell<HashMap<String, String>> = RefCell::new(HashMap::new());
    }
    pub(super) fn write(key: &str, value: &str) -> Result<()> {
        MEMORY.with_borrow_mut(|entries| entries.insert(key.to_owned(), value.to_owned()));
        Ok(())
    }
    pub(super) fn read(key: &str) -> Result<Zeroizing<String>> {
        MEMORY.with_borrow(|entries| entries.get(key).cloned().map(Zeroizing::new).ok_or(STORAGE))
    }
    pub(super) fn remove(key: &str) -> Result<()> {
        MEMORY.with_borrow_mut(|entries| entries.remove(key));
        Ok(())
    }
}
