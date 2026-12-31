//! Stage and unstage using the existing transaction. Discard writes one checked file only.
use super::{
    changes::Change,
    commit::{self, IndexTransaction},
    current, file_actions, file_at, patch,
};
use super::{checked_paths, GitError, Part, Response, Result, Scope, SelectedFile};
use std::{
    fs,
    io::Write,
    path::Path,
    process::{Command, Stdio},
};

pub(super) enum Edit {
    Stage(Option<Part>),
    Unstage(Option<Part>),
    Discard(Part),
}

pub(super) fn run(command: &mut Command) -> Result<()> {
    let result = command.status().map_err(|_| GitError::Unavailable)?;
    if result.success() {
        Ok(())
    } else {
        Err(GitError::Operation)
    }
}

pub(super) fn input(command: &mut Command, bytes: &[u8]) -> Result<Vec<u8>> {
    let mut child = command
        .stdin(Stdio::piped())
        .spawn()
        .map_err(|_| GitError::Unavailable)?;
    let written = child
        .stdin
        .take()
        .ok_or(GitError::Operation)?
        .write_all(bytes);
    let result = child.wait_with_output().map_err(|_| GitError::Operation)?;
    if !result.status.success() || written.is_err() {
        return Err(GitError::Operation);
    }
    Ok(result.stdout)
}

pub(super) fn update(
    mut command: Command,
    path: &str,
    item: patch::Materialized,
    txn: (&Path, &IndexTransaction),
) -> Result<()> {
    if item.remove {
        return run(command.args(["update-index", "--force-remove", "--", path]));
    }
    let (root, index) = txn;
    let bytes = input(
        index
            .command(root)
            .args(["hash-object", "-w", "--stdin"])
            .stdout(Stdio::piped()),
        item.text.as_bytes(),
    )?;
    let hash = std::str::from_utf8(&bytes)
        .map_err(|_| GitError::Operation)?
        .trim();
    run(command.args([
        "update-index",
        "--add",
        "--cacheinfo",
        &item.mode,
        hash,
        path,
    ]))
}

fn unstage(
    root: &Path,
    transaction: &IndexTransaction,
    head: Option<&str>,
    paths: &[String],
) -> Result<()> {
    let specs = transaction.pathspec(paths)?;
    let mut command = transaction.command(root);
    if let Some(head) = head {
        command
            .args([
                "restore",
                "--source",
                head,
                "--staged",
                "--pathspec-file-nul",
                "--pathspec-from-file",
            ])
            .arg(specs);
    } else {
        command
            .args(["update-index", "--force-remove", "-z", "--stdin"])
            .stdin(fs::File::open(specs).map_err(|_| GitError::Operation)?);
    }
    run(&mut command)
}

fn single<'a>(state: &'a super::changes::Changes, files: &[SelectedFile]) -> Result<&'a Change> {
    let [file] = files else {
        return Err(GitError::Selection);
    };
    file_at(state, file)
}

fn verify_working(root: &Path, file: &Change) -> Result<()> {
    let now = super::changes::read(root)?;
    if now.integration.is_some()
        || !now
            .files
            .iter()
            .any(|item| item.path == file.path && item.version == file.version && !item.conflict)
    {
        return Err(GitError::Changed);
    }
    file_actions::validate_file(root, &file.path)
}

fn restore_working(
    root: &Path,
    transaction: &IndexTransaction,
    file: &Change,
    part: &Part,
) -> Result<()> {
    // Never delete an untracked file or replace a symlink from the line editor.
    if file.status == "??" || file.submodule {
        return Err(GitError::Selection);
    }
    file_actions::validate_file(root, &file.path)?;
    if !file.status.ends_with('D') {
        let Response::Source {
            text,
            revision,
            read_only: false,
        } = super::source::read(root, file)?
        else {
            return Err(GitError::File);
        };
        let result = patch::discard(root, file, part, &text)?;
        verify_working(root, file)?;
        transaction.verify()?;
        super::source::save(root, &file.path, result, revision)?;
        return Ok(());
    }
    let target = root.join(&file.path);
    let _lock = crate::codex_gui::project_editor::locks::acquire(&target, false)
        .map_err(|_| GitError::Locked)?;
    let projected = patch::materialize(root, file, Scope::Unstaged, (part, true))?;
    if projected.remove {
        return Err(GitError::Selection);
    }
    update(
        transaction.command(root),
        &file.path,
        projected,
        (root, transaction),
    )?;
    verify_working(root, file)?;
    transaction.verify()?;
    // A concurrently recreated path must win. Never force checkout over it.
    run(transaction
        .command(root)
        .args(["checkout-index", "--", &file.path]))
}

fn verify_files(
    root: &Path,
    files: &[SelectedFile],
    state: &super::changes::Changes,
    edit: &Edit,
) -> Result<()> {
    let chosen: std::collections::HashSet<_> =
        files.iter().map(|file| file.path.as_str()).collect();
    for current in state
        .files
        .iter()
        .filter(|file| chosen.contains(file.path.as_str()))
    {
        let status = current.status.as_bytes();
        let possible = match edit {
            Edit::Stage(_) | Edit::Discard(_) => status[1] != b' ',
            Edit::Unstage(_) => status[0] != b' ' && current.status != "??",
        };
        if !possible || current.submodule {
            return Err(GitError::Selection);
        }
        file_actions::validate_file(root, &current.path)?;
    }
    Ok(())
}

pub(super) fn change(
    root: &Path,
    head: Option<&str>,
    files: &[SelectedFile],
    edit: Edit,
) -> Result<Response> {
    let transaction = IndexTransaction::new(root)?;
    let state = current(root, head)?;
    let paths = checked_paths(&state, files)?;
    verify_files(root, files, &state, &edit)?;
    match edit {
        Edit::Stage(None) => commit::stage(&transaction, root, &paths)?,
        Edit::Unstage(None) => unstage(root, &transaction, head, &paths)?,
        Edit::Discard(part) => {
            restore_working(root, &transaction, single(&state, files)?, &part)?;
            return Ok(Response::Done { saved: None });
        }
        Edit::Stage(Some(ref part)) | Edit::Unstage(Some(ref part)) => {
            let reverse = matches!(edit, Edit::Unstage(_));
            let scope = if reverse {
                Scope::Staged
            } else {
                Scope::Unstaged
            };
            let file = single(&state, files)?;
            let projected = patch::materialize(root, file, scope, (part, reverse))?;
            update(
                transaction.command(root),
                &file.path,
                projected,
                (root, &transaction),
            )?;
        }
    }
    checked_paths(&current(root, head)?, files)?;
    transaction.publish()?;
    Ok(Response::Done { saved: None })
}
