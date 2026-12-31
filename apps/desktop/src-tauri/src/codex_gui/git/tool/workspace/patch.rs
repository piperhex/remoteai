//! Guarded patch import/export. Parse target paths with Git before either checking or applying.
use super::{
    changes, command, commit, file_actions, history, integration, snapshots::Store, validate_path,
    Response, Result, SelectedFile, LARGE, LINK_ERROR, NO_DATA, STALE, WRITE_ERROR,
};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{
    collections::HashSet,
    fs,
    io::{ErrorKind, Read, Write},
    path::Path,
    process::Stdio,
};

pub(super) const LIMIT: u64 = 2 * 1024 * 1024;
const INVALID: super::GitError = super::GitError::Workspace("client.gitExtras.patchInvalid");

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Input {
    patch: String,
    version: String,
}

pub(super) fn text(bytes: Vec<u8>) -> Result<String> {
    String::from_utf8(bytes).map_err(|_| INVALID)
}

pub(super) fn preview(text: String) -> Result<Response> {
    if text.is_empty() {
        return Err(NO_DATA);
    }
    if text.len() as u64 > LIMIT {
        return Err(LARGE);
    }
    Ok(Response::Diff {
        text,
        truncated: false,
    })
}

pub(super) fn selected(root: &Path, head: &str, files: &[SelectedFile]) -> Result<Vec<String>> {
    super::check_head(root, head)?;
    let state = changes::read(root)?;
    if state.files.iter().any(|item| item.conflict) {
        return Err(super::GitError::Conflict);
    }
    let selected: HashSet<_> = files.iter().map(|item| item.path.as_str()).collect();
    if selected.len() != files.len()
        || state
            .files
            .iter()
            .any(|file| file.submodule && selected.contains(file.path.as_str()))
    {
        return Err(LINK_ERROR);
    }
    let paths = commit::selected_paths(&state, files)?;
    file_actions::validate_removed(root, &state.files, &paths)?;
    if state
        .files
        .iter()
        .any(|item| !selected.contains(item.path.as_str()) && paths.contains(&item.path))
    {
        return Err(STALE);
    }
    Ok(paths)
}

pub(super) fn content(root: &Path, head: &str, files: &[SelectedFile]) -> Result<String> {
    let paths = selected(root, head, files)?;
    let store = Store::new(root)?;
    let snapshot = store.capture(root, head, &paths)?;
    selected(root, head, files)?;
    let data = store.patch(root, head, &snapshot, &[])?;
    if data.is_empty() {
        return Err(NO_DATA);
    }
    Ok(data)
}

fn file(data: &str) -> Result<tempfile::NamedTempFile> {
    if data.is_empty() || data.len() as u64 > LIMIT || data.contains('\0') {
        return Err(INVALID);
    }
    let mut file = tempfile::NamedTempFile::new().map_err(|_| WRITE_ERROR)?;
    file.write_all(data.as_bytes()).map_err(|_| WRITE_ERROR)?;
    Ok(file)
}

fn verify_mode(data: &str) -> Result<()> {
    for line in data.lines() {
        if [
            "new file mode ",
            "old mode ",
            "new mode ",
            "deleted file mode ",
        ]
        .iter()
        .any(|prefix| {
            line.strip_prefix(prefix)
                .is_some_and(|mode| !matches!(mode, "100644" | "100755"))
        }) {
            return Err(LINK_ERROR);
        }
        if line.starts_with("rename from ") || line.starts_with("copy from ") {
            // Import only patches whose complete mutation set is represented by numstat.
            return Err(INVALID);
        }
    }
    Ok(())
}

pub(super) fn paths(root: &Path, data: &str) -> Result<Vec<String>> {
    verify_mode(data)?;
    let input = file(data)?;
    let mut git = command(root);
    git.args(["apply", "--numstat", "-z", "-p1", "--"])
        .arg(input.path());
    let (bytes, limited) = history::bounded_command(git, LIMIT, false).map_err(|_| INVALID)?;
    if limited {
        return Err(LARGE);
    }
    let mut paths = vec![];
    let mut seen = HashSet::new();
    for row in text(bytes)?.split_terminator('\0') {
        let path = row.splitn(3, '\t').nth(2).ok_or(INVALID)?;
        validate_path(path)?;
        if !seen.insert(path) || paths.len() >= 5_000 {
            return Err(INVALID);
        }
        file_actions::validate_file(root, path)?;
        if root
            .join(path)
            .symlink_metadata()
            .is_ok_and(|m| !m.is_file())
        {
            return Err(LINK_ERROR);
        }
        paths.push(path.to_owned());
    }
    if paths.is_empty() {
        return Err(INVALID);
    }
    Ok(paths)
}

pub(super) fn run(root: &Path, data: &str, dry_run: bool) -> Result<()> {
    let input = file(data)?;
    let mut git = command(root);
    git.args(["apply", "--whitespace=nowarn", "-p1"]);
    if dry_run {
        git.arg("--check");
    }
    let status = git
        .arg("--")
        .arg(input.path())
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map_err(|_| INVALID)?;
    if !status.success() {
        return Err(INVALID);
    }
    Ok(())
}

/// A patch may still apply cleanly after a different part of a file changes. Pin the
/// actual bytes when the user opens the preview, including files ignored by status.
fn hash_targets(root: &Path, files: &[String], hash: &mut Sha256) -> Result<()> {
    let mut remaining = super::snapshots::LIMIT;
    for path in files {
        hash.update(path.as_bytes());
        hash.update([0]);
        let file = root.join(path);
        let meta = match file.symlink_metadata() {
            Ok(meta) if meta.is_file() => meta,
            Err(err) if err.kind() == ErrorKind::NotFound => {
                hash.update([0]);
                continue;
            }
            _ => return Err(LINK_ERROR),
        };
        remaining = remaining.checked_sub(meta.len()).ok_or(LARGE)?;
        let mut contents = Sha256::new();
        let mut stream = fs::File::open(file)
            .map_err(|_| STALE)?
            .take(meta.len() + 1);
        let read = std::io::copy(&mut stream, &mut contents).map_err(|_| STALE)?;
        if read != meta.len() {
            return Err(STALE);
        }
        hash.update([1]);
        hash.update(contents.finalize());
    }
    Ok(())
}

fn validate(root: &Path, data: &str) -> Result<(Vec<String>, String)> {
    super::validate_index(root)?;
    let files = paths(root, data)?;
    run(root, data, true)?;
    let mut hash = integration::fingerprint(root)?;
    hash.update(Sha256::digest(data.as_bytes()));
    hash_targets(root, &files, &mut hash)?;
    for entry in changes::read(root)?.files {
        if files.contains(&entry.path) {
            hash.update(entry.version);
        }
    }
    Ok((files, format!("{:x}", hash.finalize())))
}

pub(super) fn check(root: &Path, data: &str) -> Result<Response> {
    let (paths, version) = validate(root, data)?;
    Ok(Response::Checked { paths, version })
}

pub(super) fn apply(root: &Path, input: Input) -> Result<Response> {
    if validate(root, &input.patch)?.1 != input.version {
        return Err(STALE);
    }
    run(root, &input.patch, false)?;
    Ok(Response::Done)
}

pub(super) fn apply_saved(root: &Path, data: &str, expected: &[String]) -> Result<Response> {
    let targets = paths(root, data)?;
    if targets.len() != expected.len() || !expected.iter().all(|path| targets.contains(path)) {
        return Err(STALE);
    }
    let state = changes::read(root)?;
    file_actions::validate_scope(&state.files, &targets)?;
    if state.files.iter().any(|entry| {
        targets.contains(&entry.path)
            || entry
                .original_path
                .as_ref()
                .is_some_and(|path| targets.contains(path))
    }) {
        return Err(super::GitError::Workspace("client.gitExtras.keepLocal"));
    }
    integration::protect_paths(root, &targets)?;
    run(root, data, true)?;
    run(root, data, false)?;
    Ok(Response::Done)
}
