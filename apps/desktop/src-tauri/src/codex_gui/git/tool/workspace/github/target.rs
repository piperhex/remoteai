//! Use a repository identity obtained from the host's gh response. No route, owner or
//! hostname from a viewer is passed to gh until checked against that trusted response.
use super::{
    commit_files, gh, read, GitError, Result, Summary, Target, BAD_INPUT, FIELDS, STALE,
    UNCONFIRMED,
};
use serde_json::Value;
use std::path::Path;
use url::Url;

#[derive(Clone, Debug, Eq, PartialEq)]
pub(super) struct Repository {
    host: String,
    pub(super) slug: String,
}

fn valid_name(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 255
        && !matches!(value, "." | "..")
        && !value.starts_with('-')
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
}

impl Repository {
    /// A GitHub or Enterprise web URL with exactly one owner/repository pair.
    pub(super) fn from_web(input: &str) -> Result<Self> {
        let parsed = Url::parse(input).map_err(|_| BAD_INPUT)?;
        if parsed.scheme() != "https"
            || !parsed.username().is_empty()
            || parsed.password().is_some()
            || parsed.query().is_some()
            || parsed.fragment().is_some()
        {
            return Err(BAD_INPUT);
        }
        let repo = Self::from_parts(&parsed)?;
        if repo.web_url() != input {
            return Err(BAD_INPUT);
        }
        Ok(repo)
    }

    fn from_parts(parsed: &Url) -> Result<Self> {
        let hostname = parsed.host_str().ok_or(BAD_INPUT)?;
        let path = parsed.path().trim_matches('/');
        let (owner, name) = path.split_once('/').ok_or(BAD_INPUT)?;
        if !valid_name(owner)
            || !valid_name(name)
            || !valid_name(hostname)
            || hostname.contains('_')
        {
            return Err(BAD_INPUT);
        }
        let host = parsed
            .port()
            .map_or_else(|| hostname.to_owned(), |p| format!("{hostname}:{p}"));
        Ok(Self {
            host,
            slug: format!("{owner}/{name}"),
        })
    }

    /// Strip authentication data from the configured Git transport. Never expose the raw URL.
    pub(super) fn from_remote(value: &str) -> Result<Self> {
        let mut parsed = if value.contains("://") {
            Url::parse(value).map_err(|_| BAD_INPUT)?
        } else {
            let (server, name) = value.split_once(':').ok_or(BAD_INPUT)?;
            Url::parse(&format!("ssh://{server}/{name}")).map_err(|_| BAD_INPUT)?
        };
        if !matches!(parsed.scheme(), "https" | "ssh" | "git")
            || parsed.query().is_some()
            || parsed.fragment().is_some()
        {
            return Err(BAD_INPUT);
        }
        if parsed.scheme() != "https" {
            parsed.set_port(None).map_err(|_| BAD_INPUT)?;
        }
        let mut repo = Self::from_parts(&parsed)?;
        repo.slug = repo
            .slug
            .strip_suffix(".git")
            .unwrap_or(&repo.slug)
            .to_owned();
        if !repo.slug.split('/').all(valid_name) {
            return Err(BAD_INPUT);
        }
        Ok(repo)
    }

    pub(super) fn web_url(&self) -> String {
        format!("https://{}/{}", self.host, self.slug)
    }

    pub(super) fn same_host(&self, other: &Self) -> bool {
        self.host == other.host
    }

    pub(super) fn path(&self, suffix: &str) -> String {
        format!("repos/{}/{suffix}", self.slug)
    }

    pub(super) fn read(&self, root: &Path, suffix: &str) -> Result<Value> {
        read(root, &["api", "--hostname", &self.host, &self.path(suffix)])
    }

    pub(super) fn send(
        &self,
        root: &Path,
        method: &str,
        suffix: &str,
        data: Value,
    ) -> Result<Value> {
        let bytes = gh(
            root,
            &[
                "api",
                "--hostname",
                &self.host,
                &self.path(suffix),
                "--method",
                method,
                "--input",
                "-",
            ],
            Some(data),
        )?;
        serde_json::from_slice(&bytes).map_err(|_| UNCONFIRMED)
    }
}

impl Summary {
    pub(super) fn repository(&self) -> Result<Repository> {
        if self.number == 0 {
            return Err(BAD_INPUT);
        }
        let prefix = self
            .url
            .strip_suffix(&format!("/pull/{}", self.number))
            .ok_or(BAD_INPUT)?;
        Repository::from_web(prefix)
    }

    pub(super) fn check(&self, target: &Target, open: bool) -> Result<Repository> {
        if self.number != target.number
            || self.head_ref_oid != target.oid
            || self.url != target.url
            || self.base_ref_name != target.base
            || self.base_ref_oid != target.base_oid
            || (open && self.state != "OPEN")
        {
            return Err(STALE);
        }
        self.repository()
    }
}

pub(super) fn verify(root: &Path, pr: &Target, open: bool) -> Result<Repository> {
    if pr.number == 0 || pr.url.len() > 2048 || pr.base.is_empty() {
        return Err(BAD_INPUT);
    }
    commit_files::validate_commit(&pr.oid)?;
    commit_files::validate_commit(&pr.base_oid)?;
    let value = read(
        root,
        &["pr", "view", &pr.number.to_string(), "--json", FIELDS],
    )?;
    let summary: Summary = serde_json::from_value(value).map_err(|_| GitError::ReviewGithub)?;
    summary.check(pr, open)
}
