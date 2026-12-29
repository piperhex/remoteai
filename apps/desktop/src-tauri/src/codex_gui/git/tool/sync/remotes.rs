use super::{apply, network, output, run, validate_branch, GitError, Response, Result};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{fs, path::Path};
use url::Url;

const INVALID_URL: &str = "client.gitSync.invalidUrl";
const INVALID_REMOTE: &str = "client.gitSync.invalidRemote";
const REMOTE_FAILED: &str = "client.gitSync.remoteFailed";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Remote {
    pub(super) name: String,
    url: String,
    pub(super) push_url: String,
    version: String,
    pub(super) multiple: bool,
    redacted: bool,
    different_push: bool,
}

fn safe_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 200
        && !name.starts_with(['-', '.', '/'])
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-/".contains(&b))
}

fn validate_name(root: &Path, name: &str) -> Result<()> {
    if !safe_name(name)
        || !run(
            root,
            &["check-ref-format", &format!("refs/remotes/{name}/ref")],
        )?
        .status
        .success()
    {
        return Err(GitError::Sync(INVALID_REMOTE));
    }
    Ok(())
}

fn safe_ssh_user(name: &str) -> bool {
    name.is_empty() || (safe_name(name) && !name.contains('/'))
}

fn valid_scp(input: &str) -> bool {
    let Some((host, path)) = input.split_once(':') else {
        return false;
    };
    let Some((user, host)) = host.split_once('@') else {
        return false;
    };
    !user.is_empty()
        && safe_ssh_user(user)
        && !host.is_empty()
        && !host.starts_with(['-', '.'])
        && host
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b".-".contains(&b))
        && !path.is_empty()
        && !path.starts_with('-')
        && !path.contains(['@', ':', '?', '#'])
}

pub(super) fn validate_url(input: &str) -> Result<()> {
    let valid = input.len() <= 2048
        && !input.contains(['\\', '\0'])
        && !has_private_marker(input)
        && !input.chars().any(|c| c.is_control() || c.is_whitespace())
        && (valid_scp(input)
            || ((input.starts_with("https://") || input.starts_with("ssh://"))
                && Url::parse(input).is_ok_and(|url| {
                    ((url.scheme() == "https" && url.username().is_empty())
                        || (url.scheme() == "ssh" && safe_ssh_user(url.username())))
                        && url.host_str().is_some_and(|host| !host.starts_with('-'))
                        && url.password().is_none()
                        && url.query().is_none()
                        && url.fragment().is_none()
                        && url.path().len() > 1
                })));
    if valid {
        Ok(())
    } else {
        Err(GitError::Sync(INVALID_URL))
    }
}

fn has_private_marker(input: &str) -> bool {
    let decoded = percent_encoding::percent_decode_str(input)
        .decode_utf8_lossy()
        .to_ascii_lowercase();
    [
        "github_pat_",
        "ghp_",
        "glpat-",
        "access_token=",
        "token=",
        "api_key=",
        "password=",
    ]
    .iter()
    .any(|value| decoded.contains(value))
}

/// Credentials, helper commands and local filesystem locations are never returned to clients.
fn public_url(raw: &str) -> String {
    if has_private_marker(raw) || raw.chars().any(char::is_control) {
        return String::new();
    }
    if valid_scp(raw) {
        return if raw.starts_with("git@") {
            raw.to_owned()
        } else {
            String::new()
        };
    }
    if validate_url(raw).is_ok()
        && Url::parse(raw).is_ok_and(|url| url.username().is_empty() || url.username() == "git")
    {
        return raw.to_owned();
    }
    if let Ok(mut url) = Url::parse(raw) {
        if matches!(url.scheme(), "https" | "http" | "ssh") && url.has_host() {
            if url.set_password(None).is_err() || url.set_username("").is_err() {
                return String::new();
            }
            url.set_query(None);
            url.set_fragment(None);
            return url.to_string();
        }
    }
    String::new()
}

fn read(root: &Path, name: &str) -> Result<Remote> {
    let fetch = output(root, &["remote", "get-url", "--all", "--", name])?;
    let push = output(root, &["remote", "get-url", "--push", "--all", "--", name])?;
    let mut hash = Sha256::new();
    for value in [name, &fetch, &push] {
        hash.update(value);
        hash.update([0]);
    }
    let url = public_url(fetch.lines().next().unwrap_or_default());
    let redacted = url != fetch;
    Ok(Remote {
        name: name.to_owned(),
        url,
        push_url: public_url(push.lines().next().unwrap_or_default()),
        version: format!("{:x}", hash.finalize()),
        multiple: fetch.lines().count() != 1 || push.lines().count() != 1,
        redacted,
        different_push: fetch != push,
    })
}

pub(super) fn list(root: &Path) -> Result<Vec<Remote>> {
    output(root, &["remote"])?
        .lines()
        .map(|name| read(root, name))
        .collect()
}

pub(super) fn verify(root: &Path, name: &str, version: &str) -> Result<()> {
    validate_name(root, name)?;
    let value = read(root, name).map_err(|_| GitError::Changed)?;
    if value.version != version {
        return Err(GitError::Changed);
    }
    if value.multiple {
        return Err(GitError::Sync("client.gitSync.multipleUrls"));
    }
    Ok(())
}

pub(super) fn add(root: &Path, name: &str, url: &str) -> Result<()> {
    validate_name(root, name)?;
    validate_url(url)?;
    apply(root, &["remote", "add", "--", name, url], REMOTE_FAILED)
}

pub(super) fn edit(root: &Path, name: &str, version: &str, url: &str) -> Result<()> {
    verify(root, name, version)?;
    validate_url(url)?;
    apply(root, &["remote", "set-url", "--", name, url], REMOTE_FAILED)
}

pub(super) fn remove(root: &Path, name: &str, version: &str) -> Result<()> {
    verify(root, name, version)?;
    apply(root, &["remote", "remove", "--", name], REMOTE_FAILED)
}

pub(super) fn require_project(cwd: &Path) -> Result<()> {
    if cwd.parent().is_none()
        || cwd
            .components()
            .any(|part| part.as_os_str().eq_ignore_ascii_case(".git"))
        || cwd.join(".git").symlink_metadata().is_ok()
        || run(cwd, &["rev-parse", "--git-dir"])?.status.success()
    {
        return Err(GitError::Sync("client.gitSync.existingRepo"));
    }
    Ok(())
}

pub(super) fn init(cwd: &Path, branch: &str) -> Result<Response> {
    require_project(cwd)?;
    validate_branch(cwd, branch)?;
    apply(
        cwd,
        &["init", "-b", branch, "--", "."],
        "client.gitSync.initFailed",
    )?;
    Ok(Response::Done)
}

pub(super) fn clone_into(
    cwd: &Path,
    url: &str,
    depth: Option<u32>,
    recursive: bool,
) -> Result<Response> {
    require_project(cwd)?;
    validate_url(url)?;
    if fs::read_dir(cwd)
        .map_err(|_| GitError::Directory)?
        .next()
        .is_some()
    {
        return Err(GitError::Sync("client.gitSync.emptyFolder"));
    }
    let mut args = vec!["clone", "--no-local"];
    let limit;
    if let Some(count) = depth {
        if !(1..=1_000_000).contains(&count) {
            return Err(GitError::Sync("client.gitSync.invalidDepth"));
        }
        limit = count.to_string();
        args.extend(["--depth", &limit]);
    }
    if recursive {
        args.push("--recurse-submodules");
    }
    args.extend(["--", url, "."]);
    network::run(cwd, &args, GitError::Sync("client.gitSync.cloneFailed"))?;
    Ok(Response::Done)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reject_helper_urls_and_credentials() {
        for input in [
            "file:///x",
            "ext::x",
            "-oProxyCommand",
            "git@-example:test",
            "ssh://-x/a",
            "https://name:password@example.org/repo",
            "https:example.org/repo",
            "https://example.org/ghp_private/repo",
            "https://host/project?access_token=private",
            "http://host/repo",
            "https://host/ghp%5Fhidden",
            "https://example.org/r?private=q",
            "git@host:bad\npath",
            "ssh://u:pass@host/repo",
        ] {
            assert!(validate_url(input).is_err(), "{input}");
        }
        for input in [
            "git@github.com:a/b",
            "ssh://git@host:2222/repo.git",
            "https://host/user/a.git",
        ] {
            assert!(validate_url(input).is_ok(), "{input}");
        }
        assert_eq!(
            public_url("https://secret@host/team/repo.git?key=hidden"),
            "https://host/team/repo.git"
        );
        assert_eq!(public_url("C:/private/repo"), "");
        assert_eq!(public_url("https://host/team/ghp_private.git"), "");
        assert_eq!(
            public_url("ssh://secret@host:3000/a.git"),
            "ssh://host:3000/a.git"
        );
        assert_eq!(public_url("token@host:repository"), "");
    }
}
