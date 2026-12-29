//! OpenSSH reads the key file on the project computer. Only the fingerprint
//! leaves the prompt helper. A changed host key is never accepted automatically.
use super::{GitError, Result};
use crate::codex_gui::platform::execution_path;
use std::{env, path::PathBuf, process::Command};

const HELPER: &str = "REMOTEAI_GIT_SSH_PROMPT";
const TRUST: &str = "REMOTEAI_GIT_SSH_TRUST";
const SECRET: &str = "REMOTEAI_GIT_SSH_PASSPHRASE";
pub(super) const MARKER: &str = "remoteai-git-host-key ";
const OPTIONS: &str = "ssh -o StrictHostKeyChecking=ask -o PasswordAuthentication=no \
    -o KbdInteractiveAuthentication=no -o NumberOfPasswordPrompts=1 -o ConnectTimeout=30";

fn fingerprint(prompt: &str) -> Option<&str> {
    let start = prompt.find("SHA256:")?;
    let key = prompt[start..]
        .split(|c: char| !c.is_ascii_alphanumeric() && !":+/".contains(c))
        .next()?;
    (key.len() == "SHA256:".len() + 43).then_some(key)
}

pub(super) fn challenge(line: &str) -> Option<&str> {
    fingerprint(line.strip_prefix(MARKER)?)
}

/// Called before Tauri starts, only in a process launched by OpenSSH as SSH_ASKPASS.
pub(crate) fn answer_ssh_prompt() -> bool {
    if env::var(HELPER).as_deref() != Ok("1") {
        return false;
    }
    let Some(prompt) = env::args_os().nth(1) else {
        return true;
    };
    let prompt = prompt.to_string_lossy();
    if prompt.starts_with("Enter passphrase for key ") {
        if let Ok(value) = env::var(SECRET) {
            println!("{value}");
        }
    } else if prompt.contains("authenticity of host") {
        if let Some(actual) = fingerprint(&prompt) {
            if env::var(TRUST).as_deref() == Ok(actual) {
                println!("yes");
                return true;
            }
            eprintln!("{MARKER}{actual}");
        }
        println!("no");
    }
    true
}

pub(super) fn key_file(value: &str) -> Result<PathBuf> {
    const BAD_KEY: GitError = GitError::Sync("client.gitProject.keyError");
    if value.len() > 4096 || value.chars().any(char::is_control) {
        return Err(BAD_KEY);
    }
    let path = match value.strip_prefix("~/") {
        Some(relative) => dirs::home_dir().ok_or(BAD_KEY)?.join(relative),
        None => PathBuf::from(value),
    };
    if !path.is_absolute()
        || !path.is_file()
        || path
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("pub"))
    {
        return Err(BAD_KEY);
    }
    path.canonicalize().map_err(|_| BAD_KEY)
}

pub(super) fn configure(
    git: &mut Command,
    path: &str,
    secret: &str,
    trust: Option<&str>,
) -> Result<()> {
    let mut command = OPTIONS.to_owned();
    if !path.is_empty() {
        let key = execution_path(&key_file(path)?);
        // Git expands this constant command via sh. Never splice an IPC value into it.
        git.env("REMOTEAI_GIT_KEY_PATH", key);
        command.push_str(" -o IdentitiesOnly=yes -i \"$REMOTEAI_GIT_KEY_PATH\"");
    }
    #[cfg(test)]
    if let Some(dir) = env::var_os("REMOTEAI_GIT_TEST_DIR") {
        // Isolate the end-to-end test even on systems that ignore HOME for known_hosts.
        git.env(
            "REMOTEAI_TEST_HOSTS",
            PathBuf::from(dir).join("known_hosts"),
        );
        command.push_str(" -F none -o \"UserKnownHostsFile=$REMOTEAI_TEST_HOSTS\"");
    }
    // Cargo only supplies the helper path to integration tests. Clippy also builds the library test target.
    #[cfg(test)]
    let helper = option_env!("CARGO_BIN_EXE_csw").ok_or(GitError::Unavailable)?;
    #[cfg(not(test))]
    let helper = env::current_exe().map_err(|_| GitError::Unavailable)?;
    git.env("GIT_SSH_COMMAND", command)
        .env("GIT_SSH_VARIANT", "ssh")
        .env("SSH_ASKPASS_REQUIRE", "force")
        .env("SSH_ASKPASS", helper)
        .env(HELPER, "1")
        .env(SECRET, secret)
        .env(TRUST, trust.unwrap_or(""));
    if env::var_os("DISPLAY").is_none() {
        git.env("DISPLAY", ":0");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_an_exact_openssh_fingerprint_can_be_confirmed() {
        let expected = format!("SHA256:{}", "A".repeat(43));
        let prompt = format!(
            "The authenticity of host 'server'...\nED25519 key fingerprint is {expected}.\n"
        );
        assert_eq!(fingerprint(&prompt), Some(expected.as_str()));
        assert_eq!(
            challenge(&format!("{MARKER}{expected}")),
            Some(expected.as_str())
        );
        assert_eq!(challenge(&prompt), None);
        assert_eq!(fingerprint("SHA256:bad"), None);
        assert!(key_file("relative/key").is_err());
    }
}
