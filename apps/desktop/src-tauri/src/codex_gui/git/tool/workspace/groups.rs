//! Named change lists are per checkout. Updating their membership never touches the Git index.
use super::{
    changes, file_actions, integration::git_path, validate_name, validate_path, Response, Result,
    LARGE, LINK_ERROR, STALE, WRITE_ERROR,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::HashSet,
    fs,
    io::{ErrorKind, Write},
    path::Path,
};

const GROUPS: &str = "remoteai-groups.json";

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Group {
    name: String,
    paths: Vec<String>,
}

pub(super) fn load(path: &Path, limit: u64) -> Result<Vec<u8>> {
    match path.symlink_metadata() {
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(vec![]),
        Ok(metadata) if metadata.is_file() && metadata.len() > limit => Err(LARGE),
        Ok(metadata) if metadata.is_file() => fs::read(path).map_err(|_| WRITE_ERROR),
        _ => Err(LINK_ERROR),
    }
}

pub(super) fn persist(path: &Path, data: &[u8]) -> Result<()> {
    let mut target = tempfile::NamedTempFile::new_in(path.parent().ok_or(LINK_ERROR)?)
        .map_err(|_| WRITE_ERROR)?;
    target
        .write_all(data)
        .and_then(|()| target.as_file().sync_all())
        .map_err(|_| WRITE_ERROR)?;
    if let Ok(existing) = path.symlink_metadata() {
        if !existing.is_file() {
            return Err(LINK_ERROR);
        }
        target
            .as_file()
            .set_permissions(existing.permissions())
            .map_err(|_| WRITE_ERROR)?;
    }
    target.persist(path).map_err(|_| WRITE_ERROR)?;
    Ok(())
}

fn validate(groups: &[Group]) -> Result<()> {
    let mut labels = HashSet::new();
    let mut paths = HashSet::new();
    if groups.len() > 100 {
        return Err(LARGE);
    }
    for group in groups {
        validate_name(&group.name)?;
        if !labels.insert(group.name.trim()) {
            return Err(STALE);
        }
        for path in &group.paths {
            validate_path(path)?;
            if !paths.insert(path) {
                return Err(STALE);
            }
        }
    }
    Ok(())
}

pub(super) fn read(root: &Path) -> Result<Response> {
    let data = load(&git_path(root, GROUPS)?, 512 * 1024)?;
    let groups: Vec<Group> = if data.is_empty() {
        vec![]
    } else {
        serde_json::from_slice(&data).map_err(|_| WRITE_ERROR)?
    };
    validate(&groups)?;
    let version = format!("{:x}", Sha256::digest(&data));
    Ok(Response::Groups { version, groups })
}

pub(super) fn write(root: &Path, expected: &str, groups: Vec<Group>) -> Result<Response> {
    validate(&groups)?;
    let data = serde_json::to_vec(&groups).map_err(|_| WRITE_ERROR)?;
    if data.len() > 512 * 1024 {
        return Err(LARGE);
    }
    if !matches!(read(root)?, Response::Groups { version, .. } if version == expected) {
        return Err(STALE);
    }
    persist(&git_path(root, GROUPS)?, &data)?;
    read(root)
}

fn literal_rule(path: &str) -> Result<String> {
    validate_path(path)?;
    if path.contains(['\n', '\r']) {
        return Err(LINK_ERROR);
    }
    let mut rule = String::from("/");
    for c in path.chars() {
        if matches!(c, '?' | '*' | '[' | ']' | ' ' | '#' | '!') {
            rule.push('\\');
        }
        rule.push(c);
    }
    Ok(rule)
}

pub(super) fn ignore(root: &Path, file: super::SelectedFile, local: bool) -> Result<Response> {
    let current = changes::read(root)?;
    if !current
        .files
        .iter()
        .any(|item| item.path == file.path && item.version == file.version && item.status == "??")
    {
        return Err(STALE);
    }
    let rule = literal_rule(&file.path)?;
    let target = if local {
        let path = git_path(root, "info/exclude")?;
        let parent = path.parent().ok_or(LINK_ERROR)?;
        if !parent.exists() {
            fs::create_dir(parent).map_err(|_| WRITE_ERROR)?;
        }
        if !parent.symlink_metadata().is_ok_and(|meta| meta.is_dir()) {
            return Err(LINK_ERROR);
        }
        path
    } else {
        file_actions::validate_file(root, ".gitignore")?;
        root.join(".gitignore")
    };
    let mut bytes = load(&target, 1024 * 1024)?;
    if !bytes.is_empty() && !bytes.ends_with(b"\n") {
        bytes.push(b'\n');
    }
    bytes.extend_from_slice(rule.as_bytes());
    bytes.push(b'\n');
    persist(&target, &bytes)?;
    Ok(Response::Done)
}
