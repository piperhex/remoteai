use super::super::{command_options, output};
use super::{changes, GitError, Result, SelectedFile};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
};

/// Lock the real index while Git commands edit a temporary copy, then publish on success.
pub(super) struct IndexTransaction {
    index: PathBuf,
    lock: PathBuf,
    temporary: PathBuf,
    owner: uuid::Uuid,
    initial: Option<[u8; 32]>,
}

fn index_version(path: &Path) -> Result<Option<[u8; 32]>> {
    match fs::symlink_metadata(path) {
        Ok(meta) if !meta.is_file() || meta.file_type().is_symlink() => return Err(GitError::File),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err(GitError::Operation),
        _ => {}
    }
    let mut source = fs::File::open(path).map_err(|_| GitError::Operation)?;
    let mut hash = Sha256::new();
    let mut chunk = [0; 16 * 1024];
    loop {
        let count = source.read(&mut chunk).map_err(|_| GitError::Operation)?;
        if count == 0 {
            break;
        }
        hash.update(&chunk[..count]);
    }
    Ok(Some(hash.finalize().into()))
}

impl IndexTransaction {
    pub(super) fn new(root: &Path) -> Result<Self> {
        let index = PathBuf::from(output(
            root,
            &["rev-parse", "--path-format=absolute", "--git-path", "index"],
        )?);
        let lock = index.with_extension("lock");
        let owner = uuid::Uuid::new_v4();
        let temporary = index.with_file_name(format!("csw-index-{owner}"));
        let mut mark = tempfile::NamedTempFile::new_in(index.parent().ok_or(GitError::Directory)?)
            .map_err(|_| GitError::Operation)?;
        mark.write_all(owner.as_bytes())
            .map_err(|_| GitError::Operation)?;
        mark.persist_noclobber(&lock)
            .map_err(|_| GitError::Locked)?;
        let mut transaction = Self {
            index,
            lock,
            temporary,
            owner,
            initial: None,
        };
        transaction.initial = index_version(&transaction.index)?;
        if transaction.initial.is_some() {
            // Git rechecks file contents when their mtime matches the index. A newer
            // copy can make a same-size edit from that tick appear unchanged.
            let modified = transaction
                .index
                .metadata()
                .and_then(|meta| meta.modified())
                .map_err(|_| GitError::Operation)?;
            fs::copy(&transaction.index, &transaction.temporary)
                .map_err(|_| GitError::Operation)?;
            fs::File::options()
                .write(true)
                .open(&transaction.temporary)
                .and_then(|copy| copy.set_modified(modified))
                .map_err(|_| GitError::Operation)?;
        }
        Ok(transaction)
    }

    pub(super) fn directory(&self) -> Result<&Path> {
        self.temporary.parent().ok_or(GitError::Directory)
    }

    pub(super) fn command(&self, root: &Path) -> Command {
        let mut command = command_options(root, false);
        command
            .env("GIT_INDEX_FILE", &self.temporary)
            .env("GIT_LITERAL_PATHSPECS", "1")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        command
    }

    fn owns_lock(&self) -> bool {
        let mut token = [0; 16];
        fs::symlink_metadata(&self.lock).is_ok_and(|meta| meta.is_file() && meta.len() == 16)
            && fs::File::open(&self.lock)
                .and_then(|mut file| file.read_exact(&mut token))
                .is_ok()
            && &token == self.owner.as_bytes()
    }

    pub(super) fn verify(&self) -> Result<()> {
        if !self.owns_lock() {
            return Err(GitError::Locked);
        }
        if index_version(&self.index)? != self.initial {
            return Err(GitError::Changed);
        }
        Ok(())
    }

    pub(super) fn publish(&self) -> Result<()> {
        self.verify()?;
        // Keep the lock in place during publication, and never remove a successor's lock on drop.
        fs::rename(&self.temporary, &self.index).map_err(|_| GitError::Operation)
    }

    /// Pass literal NUL-separated paths through a file instead of the OS command-line limit.
    pub(super) fn pathspec(&self, paths: &[String]) -> Result<PathBuf> {
        let pathspec = self.temporary.with_extension("paths");
        let mut file = fs::File::create(&pathspec).map_err(|_| GitError::Operation)?;
        for path in paths {
            file.write_all(path.as_bytes())
                .and_then(|()| file.write_all(&[0]))
                .map_err(|_| GitError::Operation)?;
        }
        Ok(pathspec)
    }
}

impl Drop for IndexTransaction {
    fn drop(&mut self) {
        for path in [
            &self.lock,
            &self.temporary,
            &self.temporary.with_extension("lock"),
            &self.temporary.with_extension("paths"),
        ] {
            if path == &self.lock && !self.owns_lock() {
                continue;
            }
            if let Err(error) = fs::remove_file(path) {
                if error.kind() != std::io::ErrorKind::NotFound {
                    eprintln!("Git index cleanup: {error}");
                }
            }
        }
    }
}

pub(super) fn selected_paths(
    current: &changes::Changes,
    selected: &[SelectedFile],
) -> Result<Vec<String>> {
    if selected.is_empty() || selected.len() > current.files.len() {
        return Err(GitError::Selection);
    }
    let by_path: HashMap<_, _> = current
        .files
        .iter()
        .map(|file| (file.path.as_str(), file))
        .collect();
    let mut paths = Vec::new();
    for selected in selected {
        let file = by_path
            .get(selected.path.as_str())
            .filter(|file| file.version == selected.version)
            .ok_or(GitError::Changed)?;
        if file.conflict {
            return Err(GitError::Conflict);
        }
        paths.push(file.path.clone());
        if let Some(original) = &file.original_path {
            paths.push(original.clone());
        }
    }
    paths.sort();
    paths.dedup();
    super::file_actions::validate_scope(&current.files, &paths)?;
    Ok(paths)
}

pub(super) fn require_idle(root: &Path) -> Result<()> {
    for name in [
        "MERGE_HEAD",
        "CHERRY_PICK_HEAD",
        "REVERT_HEAD",
        "rebase-merge",
        "rebase-apply",
    ] {
        let path = output(
            root,
            &["rev-parse", "--path-format=absolute", "--git-path", name],
        )?;
        if Path::new(&path).exists() {
            return Err(GitError::Conflict);
        }
    }
    Ok(())
}

pub(super) fn stage(transaction: &IndexTransaction, root: &Path, paths: &[String]) -> Result<()> {
    if paths.is_empty() {
        return Ok(());
    }
    // Already staged deletions and rename sources no longer exist in the index; git add rejects them.
    let listed = transaction
        .command(root)
        .args(["ls-files", "-z"])
        .stdout(Stdio::piped())
        .output()
        .map_err(|_| GitError::Unavailable)?;
    if !listed.status.success() {
        return Err(GitError::Commit);
    }
    let tracked = String::from_utf8(listed.stdout).map_err(|_| GitError::File)?;
    let tracked: HashSet<_> = tracked.split_terminator('\0').collect();
    let stage: Vec<_> = paths
        .iter()
        .filter(|path| {
            root.join(path).symlink_metadata().is_ok() || tracked.contains(path.as_str())
        })
        .cloned()
        .collect();
    if stage.is_empty() {
        return Ok(());
    }
    let status = transaction
        .command(root)
        .args(["add", "-A", "--pathspec-file-nul", "--pathspec-from-file"])
        .arg(transaction.pathspec(&stage)?)
        .status()
        .map_err(|_| GitError::Unavailable)?;
    if !status.success() {
        return Err(GitError::Commit);
    }
    Ok(())
}

/// Commit only selected working-tree files; keep all unrelated staging intact, including on failure.
pub(super) fn create(
    root: &Path,
    head: Option<&str>,
    message: &str,
    selected: &[SelectedFile],
) -> Result<String> {
    if message.trim().is_empty() || message.len() > 16_384 || message.contains('\0') {
        return Err(GitError::Selection);
    }
    require_idle(root)?;
    let transaction = IndexTransaction::new(root)?;
    let current = changes::read(root)?;
    if current.head.as_deref() != head {
        return Err(GitError::Changed);
    }
    if current.files.iter().any(|file| file.conflict) {
        return Err(GitError::Conflict);
    }
    let paths = selected_paths(&current, selected)?;
    if current.files.iter().any(|file| {
        file.submodule && !file.status.starts_with(' ') && paths.binary_search(&file.path).is_ok()
    }) {
        // git commit --only would read the child's checkout even for an explicitly staged link.
        // The staged path revalidates the same snapshot when it acquires its own index lock.
        drop(transaction);
        return super::staging::commit_index_links(root, selected, &current, message);
    }
    stage(&transaction, root, &paths)?;
    transaction.verify()?;
    let mut child = transaction
        .command(root)
        .args([
            "commit",
            "--only",
            "--file=-",
            "--pathspec-file-nul",
            "--pathspec-from-file",
        ])
        .arg(transaction.pathspec(&paths)?)
        .stdin(Stdio::piped())
        .spawn()
        .map_err(|_| GitError::Unavailable)?;
    let written = child
        .stdin
        .take()
        .ok_or(GitError::Commit)?
        .write_all(message.trim().as_bytes());
    let status = child.wait().map_err(|_| GitError::Commit)?;
    written.map_err(|_| GitError::Commit)?;
    if !status.success() {
        return Err(GitError::Commit);
    }
    transaction.publish()?;
    changes::head(root).ok_or(GitError::Commit)
}
