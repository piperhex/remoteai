//! Read commit preferences without invoking user code or reading templates outside this repository.
use super::{
    changes::Changes, file_actions, history, validate_path, GitError, Response, Result,
    SelectedFile, Selection,
};
use crate::codex_gui::git::output;
use serde::Serialize;
use std::{fs, path::Path};

const MAX_TEMPLATE_BYTES: u64 = 4_000;
const LARGE_FILE_BYTES: u64 = 50 * 1024 * 1024;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Warning {
    Detached,
    Whitespace,
    Crlf,
    LargeFile,
    Published,
    Todo,
    ConflictMarker,
}

fn template(root: &Path) -> Option<String> {
    let name = output(root, &["config", "--get", "commit.template"]).ok()?;
    validate_path(&name).ok()?;
    file_actions::validate_file(root, &name).ok()?;
    let target = root.join(name);
    let metadata = fs::symlink_metadata(&target).ok()?;
    if metadata.len() > MAX_TEMPLATE_BYTES
        || !metadata.is_file()
        || metadata.file_type().is_symlink()
    {
        return None;
    }
    let text = fs::read_to_string(target).ok()?;
    Some(
        text.lines()
            .filter(|line| !line.trim_start().starts_with('#'))
            .collect::<Vec<_>>()
            .join("\n")
            .trim()
            .to_owned(),
    )
}

pub(super) fn options(root: &Path) -> Result<Response> {
    let messages = if super::changes::head(root).is_some() {
        let args = [
            "log",
            "-20",
            "-z",
            "--no-show-signature",
            "--format=%B",
            "HEAD",
        ];
        let (bytes, truncated) = history::bounded(root, &args, 96 * 1024)?;
        let mut messages = String::from_utf8_lossy(&bytes)
            .split_terminator('\0')
            .map(|s| s.trim().to_owned())
            .collect::<Vec<_>>();
        if truncated {
            messages.pop();
        }
        messages
    } else {
        vec![]
    };
    let author = match (
        output(root, &["config", "--get", "user.name"]),
        output(root, &["config", "--get", "user.email"]),
    ) {
        (Ok(name), Ok(email)) => format!("{name} <{email}>"),
        _ => String::new(),
    };
    let signed = output(root, &["config", "--bool", "--get", "commit.gpgsign"])
        .is_ok_and(|value| value == "true");
    Ok(Response::Options {
        messages,
        template: template(root).unwrap_or_default(),
        author,
        signed,
    })
}

fn valid_author(value: &str) -> bool {
    let Some((name, email)) = value.strip_suffix('>').and_then(|v| v.rsplit_once('<')) else {
        return false;
    };
    value.len() <= 256
        && !value.chars().any(char::is_control)
        && !name.trim().is_empty()
        && !name.contains(['<', '>'])
        && email.contains('@')
        && !email.contains(['<', '>', ' '])
}

pub(super) fn validate(selection: &Selection, state: &Changes) -> Result<()> {
    if selection
        .author
        .as_deref()
        .is_some_and(|author| !valid_author(author))
    {
        return Err(GitError::Staging("client.gitStaging.invalidAuthor"));
    }
    if selection.amend && state.head.is_none() {
        return Err(GitError::Changed);
    }
    Ok(())
}

fn published(root: &Path) -> Result<bool> {
    output(
        root,
        &[
            "for-each-ref",
            "--count=1",
            "--contains=HEAD",
            "--format=%(refname)",
            "refs/remotes/",
        ],
    )
    .map(|refs| !refs.is_empty())
}

/// Amending a published tip would strand collaborators and require a forced update.
pub(super) fn allow_amend(root: &Path) -> Result<()> {
    if published(root)? {
        return Err(GitError::Staging("client.gitStaging.published"));
    }
    Ok(())
}

fn warning_lines(text: &str, warnings: &mut Vec<Warning>) {
    let mut whitespace = false;
    let mut crlf = false;
    let mut todo = false;
    let mut conflict = false;
    for line in text.split('\n').filter_map(|row| row.strip_prefix('+')) {
        if line.starts_with("++ ") {
            continue;
        }
        crlf |= line.ends_with('\r');
        whitespace |= line.trim_end_matches('\r').ends_with([' ', '\t']);
        todo |= line.contains("TODO") || line.contains("FIXME");
        conflict |= line.starts_with("<<<<<<< ") || line.starts_with(">>>>>>> ");
    }
    if whitespace {
        warnings.push(Warning::Whitespace);
    }
    if crlf {
        warnings.push(Warning::Crlf);
    }
    if todo {
        warnings.push(Warning::Todo);
    }
    if conflict {
        warnings.push(Warning::ConflictMarker);
    }
}

pub(super) fn warnings(
    root: &Path,
    state: &Changes,
    files: &[SelectedFile],
    amend: bool,
    text: &str,
) -> Result<Vec<Warning>> {
    let mut warnings = Vec::new();
    if state.branch.is_none() {
        warnings.push(Warning::Detached);
    }
    if amend && published(root)? {
        warnings.push(Warning::Published);
    }
    if files.iter().any(|f| {
        fs::symlink_metadata(root.join(&f.path)).is_ok_and(|meta| meta.len() > LARGE_FILE_BYTES)
    }) {
        warnings.push(Warning::LargeFile);
    }
    warning_lines(text, &mut warnings);
    Ok(warnings)
}
