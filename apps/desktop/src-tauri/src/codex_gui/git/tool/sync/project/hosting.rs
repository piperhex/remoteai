//! Host-side sign-in. A login grants clone access only to HTTPS URLs actually
//! returned by that same server. The viewer never receives an OAuth token.
use super::{
    auth, device, GitError, Job, ProjectJobs, Reply, Result, Task, AUTH, EXPIRED, INVALID,
    KEEP_ACCOUNT,
};
use reqwest::{blocking::Client, redirect::Policy, StatusCode};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use std::{
    collections::HashSet,
    io::Read,
    sync::Arc,
    time::{Duration, Instant},
};
use url::Url;
use uuid::Uuid;
use zeroize::Zeroizing;

const PAGE_SIZE: usize = 50;
const MAX_BODY: u64 = 4 * 1024 * 1024;
const MAX_ACCOUNTS: usize = 32;
const SERVER_ERROR: GitError = GitError::Sync("client.gitProject.serverError");
const REPO_ERROR: GitError = GitError::Sync("client.gitProject.providerError");

#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "lowercase")]
pub(in super::super) enum Provider {
    Github,
    Gitlab,
}

#[derive(Deserialize)]
struct User {
    #[serde(alias = "username")]
    login: String,
}

#[derive(Deserialize)]
struct Entry {
    #[serde(alias = "path_with_namespace")]
    full_name: String,
    #[serde(alias = "http_url_to_repo")]
    clone_url: String,
    private: Option<bool>,
    visibility: Option<String>,
}

#[derive(Serialize, Clone)]
pub(crate) struct Repository {
    name: String,
    url: String,
    private: bool,
}

struct Login {
    token: Zeroizing<String>,
    username: String,
    server: Server,
}

pub(super) struct Account {
    login: Arc<Login>,
    granted: HashSet<String>,
    page: u32,
    more: bool,
    created: Instant,
}

struct Server {
    api: String,
    origin: String,
    provider: Provider,
}

impl Server {
    fn new(provider: Provider, raw: &str) -> Result<Self> {
        if !raw.starts_with("https://")
            || raw.len() > 512
            || raw.contains(['@', '\\', '?', '#'])
            || raw.chars().any(|c| c.is_whitespace() || c.is_control())
        {
            return Err(SERVER_ERROR);
        }
        let url = Url::parse(raw).map_err(|_| SERVER_ERROR)?;
        let origin = url.origin().ascii_serialization();
        let base = url.as_str().trim_end_matches('/');
        let api = match provider {
            Provider::Github if origin == "https://github.com" && base == origin => {
                "https://api.github.com".to_owned()
            }
            Provider::Github if base == origin => format!("{base}/api/v3"),
            Provider::Github => return Err(SERVER_ERROR),
            Provider::Gitlab => format!("{base}/api/v4"),
        };
        Ok(Self {
            api,
            origin,
            provider,
        })
    }

    fn get<T: DeserializeOwned>(&self, path: &str, token: &str) -> Result<T> {
        let builder = Client::builder()
            .redirect(Policy::none())
            .https_only(true)
            .timeout(Duration::from_secs(30))
            .user_agent("RemoteAI-Git");
        #[cfg(test)]
        let builder = tests::trust_fixture(builder)?;
        let client = builder.build().map_err(|_| REPO_ERROR)?;
        let request = client.get(format!("{}{path}", self.api));
        let request = match self.provider {
            Provider::Github => request.bearer_auth(token),
            Provider::Gitlab => request.header("PRIVATE-TOKEN", token),
        };
        let response = request.send().map_err(|_| REPO_ERROR)?;
        match response.status() {
            StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => return Err(AUTH),
            StatusCode::OK => {}
            _ => return Err(REPO_ERROR),
        }
        let mut body = Vec::new();
        response
            .take(MAX_BODY + 1)
            .read_to_end(&mut body)
            .map_err(|_| REPO_ERROR)?;
        if body.len() > MAX_BODY as usize {
            return Err(REPO_ERROR);
        }
        serde_json::from_slice(&body).map_err(|_| REPO_ERROR)
    }

    fn entry(&self, entry: Entry) -> Option<Repository> {
        let name = entry.full_name;
        let url = entry.clone_url;
        if name.is_empty()
            || name.len() > 512
            || name.chars().any(char::is_control)
            || super::super::remotes::validate_url(&url).is_err()
            || Url::parse(&url).ok()?.origin().ascii_serialization() != self.origin
        {
            return None;
        }
        Some(Repository {
            name,
            url,
            private: entry
                .private
                .unwrap_or(entry.visibility.as_deref() != Some("public")),
        })
    }
}

impl Login {
    fn open(provider: Provider, server: &str, token: Zeroizing<String>) -> Result<Self> {
        auth::validate_secret(&token)?;
        let server = Server::new(provider, server)?;
        let user: User = server.get("/user", &token)?;
        if user.login.is_empty()
            || user.login.len() > 256
            || user.login.chars().any(char::is_control)
        {
            return Err(AUTH);
        }
        Ok(Self {
            token,
            username: user.login,
            server,
        })
    }

    fn list(&self, page: u32) -> Result<(Vec<Repository>, bool)> {
        let endpoint = match self.server.provider {
            Provider::Github => "/user/repos?sort=updated&direction=desc",
            Provider::Gitlab => "/projects?membership=true&order_by=last_activity_at&sort=desc",
        };
        let path = format!("{endpoint}&page={page}&per_page={PAGE_SIZE}");
        let raw: Vec<Entry> = self.server.get(&path, &self.token)?;
        let more = raw.len() >= PAGE_SIZE;
        let items = raw
            .into_iter()
            .take(PAGE_SIZE)
            .filter_map(|item| self.server.entry(item))
            .collect();
        Ok((items, more))
    }
}

impl ProjectJobs {
    fn accounts(
        &self,
    ) -> Result<std::sync::MutexGuard<'_, std::collections::HashMap<String, Account>>> {
        let mut accounts = self.accounts.lock().map_err(|_| GitError::Operation)?;
        accounts.retain(|_, account| account.created.elapsed() < KEEP_ACCOUNT);
        Ok(accounts)
    }

    pub(super) fn credentials(&self, session: &str, url: &str) -> Result<(String, String)> {
        let accounts = self.accounts()?;
        let account = accounts.get(session).ok_or(EXPIRED)?;
        if !account.granted.contains(url) {
            return Err(INVALID);
        }
        Ok((
            account.login.username.clone(),
            account.login.token.to_string(),
        ))
    }

    pub(super) fn hosting(self: &Arc<Self>, task: Task, job: &Job) -> Result<Reply> {
        let login = match task {
            Task::GithubDevice => {
                let token = device::github_device(job)?;
                Login::open(Provider::Github, "https://github.com", token)?
            }
            Task::Login {
                provider,
                server,
                token,
            } => Login::open(provider, &server, Zeroizing::new(token))?,
            Task::More { session } => return self.more(session, job),
            Task::Logout { session } => {
                self.accounts()?.remove(&session);
                return Ok(Reply::Verified);
            }
            _ => return Err(GitError::Operation),
        };
        job.check()?;
        let (items, more) = login.list(1)?;
        job.check()?;
        let username = login.username.clone();
        let session = Uuid::new_v4().to_string();
        let account = Account {
            login: Arc::new(login),
            created: Instant::now(),
            page: 1,
            more,
            granted: items.iter().map(|item| item.url.clone()).collect(),
        };
        let mut accounts = self.accounts()?;
        if accounts.len() >= MAX_ACCOUNTS {
            return Err(GitError::Locked);
        }
        accounts.insert(session.clone(), account);
        drop(accounts);
        // A disconnected viewer may never send another request to trigger lazy cleanup.
        let jobs = Arc::downgrade(self);
        let id = session.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(KEEP_ACCOUNT).await;
            if let Some(jobs) = jobs.upgrade() {
                jobs.accounts
                    .lock()
                    .unwrap_or_else(|error| error.into_inner())
                    .remove(&id);
            }
        });
        Ok(Reply::Repositories {
            username,
            session,
            items,
            more,
        })
    }

    fn more(&self, session: String, job: &Job) -> Result<Reply> {
        let (login, next) = {
            let accounts = self.accounts()?;
            let account = accounts.get(&session).ok_or(EXPIRED)?;
            if !account.more || account.page >= 1000 {
                return Err(REPO_ERROR);
            }
            (account.login.clone(), account.page + 1)
        };
        let (items, more) = login.list(next)?;
        job.check()?;
        let mut accounts = self.accounts()?;
        let account = accounts
            .get_mut(&session)
            .filter(|a| a.page + 1 == next)
            .ok_or(EXPIRED)?;
        account.page = next;
        account.more = more;
        account
            .granted
            .extend(items.iter().map(|item| item.url.clone()));
        Ok(Reply::Repositories {
            username: login.username.clone(),
            session,
            items,
            more,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    pub(super) fn trust_fixture(
        builder: reqwest::blocking::ClientBuilder,
    ) -> Result<reqwest::blocking::ClientBuilder> {
        let Some(dir) = std::env::var_os("REMOTEAI_GIT_TEST_DIR") else {
            return Ok(builder);
        };
        let pem = std::fs::read(std::path::PathBuf::from(dir).join("cert.pem"))
            .map_err(|_| REPO_ERROR)?;
        Ok(builder
            .add_root_certificate(reqwest::Certificate::from_pem(&pem).map_err(|_| REPO_ERROR)?))
    }
    #[test]
    fn provider_access_is_https_and_scoped_to_the_server() {
        for url in [
            "http://server",
            "https://user@server",
            "https://host?q=test",
            "https://host/#x",
        ] {
            assert!(Server::new(Provider::Github, url).is_err());
        }
        let server = Server::new(Provider::Gitlab, "https://source.example:8443/company/").unwrap();
        assert_eq!(server.api, "https://source.example:8443/company/api/v4");
        let repo = |url: &str| Entry {
            full_name: "org/project".to_owned(),
            clone_url: url.to_owned(),
            private: None,
            visibility: Some("private".to_owned()),
        };
        assert!(
            server
                .entry(repo("https://source.example:8443/company/org/project.git"))
                .unwrap()
                .private
        );
        assert!(server
            .entry(repo("https://other.example/org/project.git"))
            .is_none());
        assert!(server
            .entry(repo("https://source.example/org/project.git"))
            .is_none());
        let github = Server::new(Provider::Github, "https://github.com").unwrap();
        assert_eq!(github.api, "https://api.github.com");
    }
}
