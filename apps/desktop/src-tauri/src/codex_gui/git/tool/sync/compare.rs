use super::{
    commit_files, history, output, revision, run, Commit, Destination, GitError, Response, Result,
    Snapshot,
};
use std::path::Path;

const PAGE_SIZE: usize = 50;
const LOG_BYTES: u64 = 1024 * 1024;
const DIFF_BYTES: u64 = 256 * 1024;

fn diverged(root: &Path, first: Option<&str>, second: Option<&str>) -> Result<bool> {
    let (Some(a), Some(b)) = (first, second) else {
        return Ok(false);
    };
    if a == b {
        return Ok(false);
    }
    Ok(!run(root, &["merge-base", "--is-ancestor", a, b])?
        .status
        .success()
        && !run(root, &["merge-base", "--is-ancestor", b, a])?
            .status
            .success())
}

pub(super) fn preview(
    root: &Path,
    snapshot: &Snapshot,
    destination: &Destination,
    incoming: bool,
    skip: usize,
) -> Result<Response> {
    destination.verify(root)?;
    if skip > 100_000 {
        return Err(GitError::Selection);
    }
    let (_, local) = destination.source(root, snapshot)?;
    let remote = destination.expected.as_deref();
    let (source, other) = if incoming {
        (remote, local)
    } else {
        (local, remote)
    };
    let mut commits = vec![];
    let mut total = 0;
    if let Some(tip) = source {
        let remote_refs = format!("--remotes={}", destination.remote);
        let mut range = vec![tip];
        if let Some(base) = other {
            range.extend(["--not", base]);
        } else if !incoming {
            // A new branch may share its entire base with other branches on this remote.
            range.extend(["--not", &remote_refs]);
        }
        range.push("--");
        let mut count = vec!["rev-list", "--count"];
        count.extend(range.iter().copied());
        total = output(root, &count)?
            .parse::<usize>()
            .map_err(|_| GitError::Operation)?;
        commits = page(root, &range, skip)?;
    }
    Ok(Response::Preview {
        has_more: skip + commits.len() < total,
        commits,
        total,
        diverged: diverged(root, local, remote)?,
    })
}

fn page(root: &Path, range: &[&str], skip: usize) -> Result<Vec<Commit>> {
    let count = format!("--max-count={PAGE_SIZE}");
    let offset = format!("--skip={skip}");
    let mut args = vec![
        "log",
        "--topo-order",
        "--no-show-signature",
        "-z",
        &offset,
        &count,
        "--format=%H%x00%an%x00%aI%x00%s",
    ];
    args.extend(range);
    let (bytes, truncated) = history::bounded(root, &args, LOG_BYTES)?;
    if truncated {
        return Err(GitError::Operation);
    }
    let text = String::from_utf8_lossy(&bytes);
    let fields: Vec<_> = text.split_terminator('\0').collect();
    Ok(fields
        .as_chunks::<4>()
        .0
        .iter()
        .map(|row| Commit {
            hash: row[0].to_owned(),
            author: row[1].to_owned(),
            date: row[2].to_owned(),
            subject: row[3].to_owned(),
        })
        .collect())
}

pub(super) fn files(
    root: &Path,
    from: &str,
    to: Option<&str>,
    path: Option<&str>,
) -> Result<Response> {
    revision::validate_commit(root, from)?;
    if let Some(other) = to {
        revision::validate_commit(root, other)?;
    }
    let mut args = vec![
        "--no-pager",
        "diff",
        "--no-ext-diff",
        "--no-textconv",
        "--no-color",
        "--find-renames",
        "--ignore-submodules=none",
    ];
    let mut listing = args.clone();
    listing.extend(["--name-status", "-z", from]);
    listing.extend(to);
    listing.push("--");
    let (bytes, truncated) = history::bounded(root, &listing, LOG_BYTES * 2)?;
    if truncated {
        return Err(GitError::TooManyFiles);
    }
    let files = commit_files::parse(&bytes)?;
    let Some(path) = path else {
        return Ok(Response::Files { files });
    };
    let file = files
        .iter()
        .find(|item| item.path == path)
        .ok_or(GitError::Changed)?;
    args.push(from);
    args.extend(to);
    args.extend(["--", path]);
    args.extend(file.original_path.as_deref());
    let (bytes, truncated) = history::bounded(root, &args, DIFF_BYTES)?;
    Ok(Response::Diff {
        text: String::from_utf8_lossy(&bytes).into_owned(),
        truncated,
    })
}
