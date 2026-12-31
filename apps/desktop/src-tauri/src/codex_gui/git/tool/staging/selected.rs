//! Commit through an isolated HEAD-based index. Git's commit --only reads whole worktree files,
//! so it cannot represent a staged-only file or a selected subset of its changes.
use super::{
    changes::{Change, Changes},
    checked_paths, checks,
    commit::{self, IndexTransaction},
    current, file_actions, history, index, patch, GitError, Response, Result, Scope, SelectedFile,
    Selection,
};
use std::{
    collections::{BTreeMap, BTreeSet},
    path::Path,
    process::{Command, Stdio},
};

pub(super) struct Prepared<'a> {
    live: IndexTransaction,
    selected: tempfile::TempDir,
    state: Changes,
    files: &'a [SelectedFile],
}

impl<'a> Prepared<'a> {
    fn command(&self, root: &Path) -> Command {
        let mut command = self.live.command(root);
        command.env("GIT_INDEX_FILE", self.selected.path().join("index"));
        command
    }

    pub fn build(
        root: &Path,
        head: Option<&str>,
        files: &'a [SelectedFile],
        selection: &Selection,
    ) -> Result<Self> {
        let live = IndexTransaction::new(root)?;
        let state = current(root, head)?;
        let paths = checked_paths(&state, files)?;
        checks::validate(selection, &state)?;
        let selected = tempfile::Builder::new()
            .prefix("remoteai-selection-")
            .tempdir_in(live.directory()?)
            .map_err(|_| GitError::Operation)?;
        let result = Self {
            live,
            selected,
            state,
            files,
        };
        let mut command = result.command(root);
        index::run(command.args(["read-tree", head.unwrap_or("--empty")]))?;
        result.stage_working(root, selection)?;
        result.copy_selected(root, &paths)?;
        result.apply_staged_parts(root, selection)?;
        result.validate(root)?;
        Ok(result)
    }

    fn validate(&self, root: &Path) -> Result<()> {
        let now = current(root, self.state.head.as_deref())?;
        if now.branch != self.state.branch {
            return Err(GitError::Changed);
        }
        checked_paths(&now, self.files)?;
        Ok(())
    }

    fn by_path(&self) -> BTreeMap<&str, &Change> {
        self.state
            .files
            .iter()
            .map(|f| (f.path.as_str(), f))
            .collect()
    }

    fn stage_generated<'b>(
        &self,
        root: &Path,
        selection: &'b Selection,
        status: &BTreeMap<&str, &Change>,
    ) -> Result<BTreeSet<&'b str>> {
        let mut links = BTreeSet::new();
        for link in &selection.generated_gitlinks {
            let file = status.get(link.path.as_str()).ok_or(GitError::Changed)?;
            if !file.submodule
                || file.conflict
                || !links.insert(link.path.as_str())
                || !self.files.iter().any(|selected| selected.path == link.path)
            {
                return Err(GitError::Selection);
            }
            if file.index_gitlink.as_ref() != Some(&link.index)
                || file.worktree_gitlink.as_ref() != Some(&link.head)
            {
                return Err(GitError::Changed);
            }
            // Pin exactly the child commit returned to this submission. A moving checkout cannot
            // substitute a later revision, even between the status check and the index update.
            super::super::commit_files::validate_commit(&link.head)?;
            index::run(self.live.command(root).args([
                "update-index",
                "--add",
                "--cacheinfo",
                "160000",
                &link.head,
                &link.path,
            ]))?;
        }
        Ok(links)
    }

    fn stage_working(&self, root: &Path, selection: &Selection) -> Result<()> {
        let status = self.by_path();
        let parts: BTreeMap<_, _> = selection
            .parts
            .iter()
            .map(|p| (p.path.as_str(), p))
            .collect();
        let chosen: BTreeSet<_> = self.files.iter().map(|f| f.path.as_str()).collect();
        if parts.len() != selection.parts.len() || parts.keys().any(|path| !chosen.contains(path)) {
            return Err(GitError::Selection);
        }
        let generated = self.stage_generated(root, selection, &status)?;
        let mut paths = Vec::new();
        for selected in self.files {
            let file = status
                .get(selected.path.as_str())
                .ok_or(GitError::Changed)?;
            let staged = file.status != "??" && !file.status.starts_with(' ');
            if !file.submodule {
                file_actions::validate_file(root, &file.path)?;
            }
            if let Some(part) = parts.get(file.path.as_str()) {
                if staged != (part.scope == Scope::Staged) || file.submodule {
                    return Err(GitError::Selection);
                }
                if !staged {
                    let content = patch::materialize(root, file, part.scope, (&part.part, false))?;
                    index::update(
                        self.live.command(root),
                        &file.path,
                        content,
                        (root, &self.live),
                    )?;
                }
            } else if !staged && !generated.contains(file.path.as_str()) {
                // An explicitly selected staged gitlink keeps its index OID even if the checkout moved.
                paths.push(file.path.clone());
            }
        }
        commit::stage(&self.live, root, &paths)
    }

    fn copy_selected(&self, root: &Path, paths: &[String]) -> Result<()> {
        let listed = self
            .live
            .command(root)
            .args(["ls-files", "--stage", "-z"])
            .stdout(Stdio::piped())
            .output()
            .map_err(|_| GitError::Unavailable)?;
        if !listed.status.success() {
            return Err(GitError::Operation);
        }
        let text = std::str::from_utf8(&listed.stdout).map_err(|_| GitError::File)?;
        let mut entries = BTreeMap::new();
        for line in text.split_terminator('\0') {
            let (_, path) = line.split_once('\t').ok_or(GitError::File)?;
            if paths
                .binary_search_by(|item| item.as_str().cmp(path))
                .is_ok()
            {
                entries.insert(path, line);
            }
        }
        let mut edits = String::new();
        if let Some(head) = &self.state.head {
            let zeroes = "0".repeat(head.len());
            for path in paths.iter().filter(|p| !entries.contains_key(p.as_str())) {
                edits.push_str(&format!("0 {zeroes}\t{path}\0"));
            }
        }
        for entry in entries.values() {
            edits.push_str(entry);
            edits.push('\0');
        }
        index::input(
            self.command(root)
                .args(["update-index", "-z", "--index-info"]),
            edits.as_bytes(),
        )?;
        Ok(())
    }

    fn apply_staged_parts(&self, root: &Path, selection: &Selection) -> Result<()> {
        let status = self.by_path();
        for part in selection.parts.iter().filter(|p| p.scope == Scope::Staged) {
            let file = status.get(part.path.as_str()).ok_or(GitError::Changed)?;
            let content = patch::materialize(root, file, part.scope, (&part.part, false))?;
            // Keep the original full index entry. Unselected staged lines remain staged after commit.
            index::update(self.command(root), &file.path, content, (root, &self.live))?;
        }
        Ok(())
    }

    pub fn export_patch(&self, root: &Path, limit: u64) -> Result<Vec<u8>> {
        let mut cmd = self.command(root);
        cmd.args([
            "diff",
            "--cached",
            "--binary",
            "--no-renames",
            "--no-textconv",
            "--no-ext-diff",
            "--src-prefix=a/",
            "--dst-prefix=b/",
            "--full-index",
            "--no-color",
        ]);
        if let Some(head) = &self.state.head {
            cmd.arg(head);
        }
        let (bytes, truncated) = history::bounded_command(cmd, limit, false)?;
        self.validate(root)?;
        if truncated {
            return Err(GitError::PatchTooLarge);
        }
        Ok(bytes)
    }

    pub fn diff(&self, root: &Path, limit: u64) -> Result<(Vec<u8>, bool)> {
        let mut command = self.command(root);
        command.args([
            "-c",
            "core.quotePath=false",
            "--no-pager",
            "diff",
            "--cached",
            "--no-ext-diff",
            "--no-textconv",
            "--no-color",
            "--find-renames",
            "--ignore-submodules=none",
        ]);
        if let Some(head) = &self.state.head {
            command.arg(head);
        }
        let result = history::bounded_command(command, limit, false)?;
        self.validate(root)?;
        Ok(result)
    }

    pub fn preview(&self, root: &Path, selection: &Selection) -> Result<Response> {
        let (bytes, truncated) = self.diff(root, 256 * 1024)?;
        let text = String::from_utf8_lossy(&bytes).into_owned();
        let warnings = checks::warnings(root, &self.state, self.files, selection.amend, &text)?;
        Ok(Response::Preview {
            text,
            warnings,
            truncated,
        })
    }

    pub fn commit(
        &self,
        root: &Path,
        selection: &Selection,
        input: (&str, Option<&str>),
    ) -> Result<Response> {
        let (message, branch) = input;
        if self.state.branch.as_deref() != branch {
            return Err(GitError::Changed);
        }
        let message = message.trim();
        if message.is_empty() || message.len() > 16_384 || message.contains('\0') {
            return Err(GitError::Selection);
        }
        let mut command = self.command(root);
        command.args(["commit", "--file=-"]);
        if selection.amend {
            checks::allow_amend(root)?;
            command.arg("--amend");
        }
        if selection.sign_off {
            command.arg("--signoff");
        }
        if selection.sign {
            command.arg("--gpg-sign");
        }
        if let Some(author) = &selection.author {
            command.arg(format!("--author={author}"));
        }
        self.validate(root)?;
        self.live.verify()?;
        index::input(&mut command, message.as_bytes()).map_err(|_| GitError::Commit)?;
        self.live.publish()?;
        Ok(Response::Commit {
            hash: super::changes::head(root).ok_or(GitError::Commit)?,
        })
    }
}
