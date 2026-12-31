use super::{GitError, IndexTransaction, Result};
use std::{collections::HashSet, fs, path::Path, process::Stdio};

/// Git may trust cached stat data for an edit of the same size on a coarse clock.
/// Reinsert just the selected stage-zero records to clear their stat cache, keeping
/// the mode and object ID. Git must then compare contents using the actual clean filters.
fn clear_stat_cache(tx: &IndexTransaction, root: &Path, added: &[String]) -> Result<()> {
    let output = tx
        .command(root)
        .args(["ls-files", "--stage", "-z"])
        .stdout(Stdio::piped())
        .output()
        .map_err(|_| GitError::Unavailable)?;
    if !output.status.success() {
        return Err(GitError::Operation);
    }
    let selected: HashSet<_> = added.iter().map(String::as_str).collect();
    let records: Vec<_> = std::str::from_utf8(&output.stdout)
        .map_err(|_| GitError::File)?
        .split_terminator('\0')
        .filter(|record| {
            record
                .split_once('\t')
                .is_some_and(|(metadata, path)| metadata.ends_with(" 0") && selected.contains(path))
        })
        .map(str::to_owned)
        .collect();
    if records.len() != added.len() {
        return Err(GitError::Changed);
    }
    let status = tx
        .command(root)
        .args([
            "-c",
            "core.hooksPath=",
            "update-index",
            "-z",
            "--index-info",
        ])
        .stdin(fs::File::open(tx.pathspec(&records)?).map_err(|_| GitError::Operation)?)
        .status()
        .map_err(|_| GitError::Unavailable)?;
    if !status.success() {
        return Err(GitError::Operation);
    }
    Ok(())
}

pub(super) fn unstage(tx: &IndexTransaction, root: &Path, added: &[String]) -> Result<()> {
    clear_stat_cache(tx, root, added)?;
    let status = tx
        .command(root)
        .args([
            "rm",
            "--cached",
            "--quiet",
            "--pathspec-file-nul",
            "--pathspec-from-file",
        ])
        .arg(tx.pathspec(added)?)
        .status()
        .map_err(|_| GitError::Unavailable)?;
    if !status.success() {
        return Err(GitError::Changed);
    }
    Ok(())
}
