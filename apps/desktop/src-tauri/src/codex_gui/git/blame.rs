//! Shared incremental Git blame reader for revision-checked editors and diffs.
use serde::Serialize;
use std::{
    collections::HashMap,
    fs,
    io::{self, BufRead, BufReader, Read, Write},
    path::Path,
    process::{Command, Stdio},
};

const MAX_OUTPUT: u64 = 16 * 1024 * 1024;

#[derive(Debug, thiserror::Error)]
pub(in crate::codex_gui) enum BlameError {
    #[error("Git blame I/O failed")]
    Io(#[from] io::Error),
    #[error("Git blame failed")]
    Git,
    #[error("Invalid blame output")]
    Invalid,
}

#[derive(Debug, Default, Serialize)]
pub(crate) struct Annotations {
    pub(in crate::codex_gui) commits: Vec<Commit>,
    pub(in crate::codex_gui) ranges: Vec<LineRange>,
}

impl Annotations {
    pub(super) fn uncommitted(lines: usize) -> Self {
        let mut annotations = Self::default();
        if lines != 0 {
            annotations.ranges.push(LineRange {
                start: 1,
                count: lines,
                commit: None,
            });
        }
        annotations
    }
}

#[derive(Debug, Default, Serialize)]
pub(in crate::codex_gui) struct Commit {
    pub(in crate::codex_gui) hash: String,
    pub(in crate::codex_gui) author: String,
    pub(in crate::codex_gui) time: i64,
    pub(in crate::codex_gui) timezone: String,
    pub(in crate::codex_gui) summary: String,
}

#[derive(Debug, Serialize)]
pub(in crate::codex_gui) struct LineRange {
    pub(in crate::codex_gui) start: usize,
    pub(in crate::codex_gui) count: usize,
    pub(in crate::codex_gui) commit: Option<usize>,
}

pub(in crate::codex_gui) fn annotate(
    root: &Path,
    path: &Path,
    revision: Option<&str>,
    bytes: &[u8],
) -> Result<Annotations, BlameError> {
    let mut contents = tempfile::NamedTempFile::new()?;
    contents.write_all(bytes)?;
    contents.flush()?;
    read(
        root,
        path,
        Source::Snapshot(contents.path(), revision),
        None,
    )
}

pub(in crate::codex_gui) enum Source<'a> {
    Commit(&'a str),
    Snapshot(&'a Path, Option<&'a str>),
}

/// Apple Git 2.39 cannot combine --contents with a final revision. Give this one process
/// a private detached HEAD, sharing only the original repository's common Git directory.
fn pin_head(
    root: &Path,
    revision: &str,
    command: &mut Command,
) -> Result<tempfile::TempDir, BlameError> {
    let resolved = super::output(
        root,
        &[
            "rev-parse",
            "--path-format=absolute",
            "--git-common-dir",
            "--verify",
            "--end-of-options",
            &format!("{revision}^{{commit}}"),
        ],
    )
    .map_err(|_| BlameError::Git)?;
    let (common, hash) = resolved.rsplit_once('\n').ok_or(BlameError::Invalid)?;
    let common = Path::new(common.trim_end_matches('\r'));
    if !common.is_absolute() || !valid_hash(hash) {
        return Err(BlameError::Invalid);
    }
    let dir = tempfile::tempdir()?;
    fs::write(dir.path().join("HEAD"), format!("{hash}\n"))?;
    command
        .env("GIT_DIR", dir.path())
        .env("GIT_COMMON_DIR", common)
        .env("GIT_WORK_TREE", root);
    Ok(dir)
}

/// The caller validates the repository-relative path and pins the revision before starting Git.
pub(in crate::codex_gui) fn read(
    root: &Path,
    path: &Path,
    source: Source<'_>,
    range: Option<(usize, usize)>,
) -> Result<Annotations, BlameError> {
    let mut command = super::command(root);
    command.args([
        "blame",
        "--incremental",
        "--encoding=UTF-8",
        "--no-textconv",
    ]);
    if let Some((first, count)) = range {
        command.args(["-L", &format!("{first},+{count}")]);
    }
    let _head = match source {
        Source::Commit(hash) => {
            command.arg(hash);
            None
        }
        Source::Snapshot(file, revision) => {
            command.arg("--contents").arg(file);
            revision
                .map(|hash| pin_head(root, hash, &mut command))
                .transpose()?
        }
    };
    let mut child = command
        .arg("--")
        .arg(path)
        .env("GIT_LITERAL_PATHSPECS", "1")
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .stdout(Stdio::piped())
        .spawn()?;
    let parsed = child
        .stdout
        .take()
        .ok_or(BlameError::Invalid)
        .and_then(|stdout| parse_bounded(stdout, range.map_or(1, |(first, _)| first)));
    if parsed.is_err() {
        // Parsing failures must not leave Git blocked on an unread pipe.
        if let Err(error) = child.kill() {
            eprintln!("Git blame cleanup: {error}");
        }
    }
    if !child.wait()?.success() {
        return Err(BlameError::Git);
    }
    parsed
}

fn parse_bounded(stdout: impl Read, first: usize) -> Result<Annotations, BlameError> {
    let mut reader = BufReader::new(stdout.take(MAX_OUTPUT));
    let result = parse_from(reader.by_ref().lines(), first)?;
    if reader.get_ref().limit() == 0 {
        return Err(BlameError::Invalid);
    }
    Ok(result)
}

pub(in crate::codex_gui) fn parse_from(
    lines: impl Iterator<Item = io::Result<String>>,
    first: usize,
) -> Result<Annotations, BlameError> {
    let mut result = Annotations::default();
    let mut indexes = HashMap::new();
    let mut lines = lines;
    while let Some(header) = lines.next() {
        let (hash, start, count) = parse_header(&header?)?;
        let start = start.checked_sub(first).ok_or(BlameError::Invalid)? + 1;
        let mut commit = Commit {
            hash: hash.clone(),
            ..Commit::default()
        };
        let mut complete = false;
        for line in lines.by_ref() {
            let line = line?;
            if line.starts_with("filename ") {
                complete = true;
                break;
            }
            parse_metadata(&mut commit, &line)?;
        }
        if !complete {
            return Err(BlameError::Invalid);
        }
        let index = if hash.bytes().all(|byte| byte == b'0') {
            None
        } else {
            Some(*indexes.entry(hash).or_insert_with(|| {
                result.commits.push(commit);
                result.commits.len() - 1
            }))
        };
        result.ranges.push(LineRange {
            start,
            count,
            commit: index,
        });
    }
    result.ranges.sort_unstable_by_key(|range| range.start);
    let mut next = 1;
    for range in &result.ranges {
        if range.start != next {
            return Err(BlameError::Invalid);
        }
        next = next.checked_add(range.count).ok_or(BlameError::Invalid)?;
    }
    Ok(result)
}

fn valid_hash(value: &str) -> bool {
    matches!(value.len(), 40 | 64) && value.bytes().all(|byte| byte.is_ascii_hexdigit())
}

fn parse_header(header: &str) -> Result<(String, usize, usize), BlameError> {
    let fields: Vec<_> = header.split_whitespace().collect();
    if fields.len() != 4 || !valid_hash(fields[0]) {
        return Err(BlameError::Invalid);
    }
    let start = fields[2]
        .parse::<usize>()
        .map_err(|_| BlameError::Invalid)?;
    let count = fields[3]
        .parse::<usize>()
        .map_err(|_| BlameError::Invalid)?;
    if start == 0 || count == 0 {
        return Err(BlameError::Invalid);
    }
    Ok((fields[0].to_owned(), start, count))
}

fn parse_metadata(commit: &mut Commit, line: &str) -> Result<(), BlameError> {
    if let Some(value) = line.strip_prefix("author ") {
        commit.author = value.to_owned();
    }
    if let Some(value) = line.strip_prefix("author-time ") {
        commit.time = value.parse().map_err(|_| BlameError::Invalid)?;
    }
    if let Some(value) = line.strip_prefix("author-tz ") {
        commit.timezone = value.to_owned();
    }
    if let Some(value) = line.strip_prefix("summary ") {
        commit.summary = value.to_owned();
    }
    Ok(())
}
