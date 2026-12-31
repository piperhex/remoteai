//! Compare linked checkouts including local edits using an isolated index and object directory.
//! Untracked contents are never written into the repository's object database by previewing a diff.
use super::{
    changes, command, commit, commit_files, ensure_idle, file_actions, history, output, patch,
    trees, validate_path, Response, Result, SelectedFile, LARGE, LINK_ERROR, NO_DATA, STALE,
    WRITE_ERROR,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{collections::HashSet, fs, io::Write, path::Path, process::Command};

pub(super) const LIMIT: u64 = 64 * 1024 * 1024;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Pair {
    left: String,
    right: String,
}

#[derive(Serialize)]
pub(crate) struct Delta {
    path: String,
    status: String,
    safe: bool,
}

pub(super) struct Store {
    temp: tempfile::TempDir,
    objects: String,
}

impl Store {
    pub(super) fn new(root: &Path) -> Result<Self> {
        let temp = tempfile::tempdir().map_err(|_| WRITE_ERROR)?;
        fs::create_dir(temp.path().join("objects")).map_err(|_| WRITE_ERROR)?;
        let objects = output(
            root,
            &[
                "rev-parse",
                "--path-format=absolute",
                "--git-path",
                "objects",
            ],
        )?;
        let objects = serde_json::to_string(&objects).map_err(|_| LINK_ERROR)?;
        Ok(Self { temp, objects })
    }

    fn git(&self, root: &Path) -> Command {
        let mut git = command(root);
        git.env("GIT_OBJECT_DIRECTORY", self.temp.path().join("objects"))
            .env("GIT_ALTERNATE_OBJECT_DIRECTORIES", &self.objects)
            .env("GIT_INDEX_FILE", self.temp.path().join("index"))
            .env("GIT_LITERAL_PATHSPECS", "1");
        git
    }

    pub(super) fn read(&self, root: &Path, args: &[&str]) -> Result<Vec<u8>> {
        let mut git = self.git(root);
        git.args(args);
        let (data, truncated) = history::bounded_command(git, patch::LIMIT, false)?;
        if truncated {
            return Err(LARGE);
        }
        Ok(data)
    }

    pub(super) fn capture(&self, root: &Path, head: &str, paths: &[String]) -> Result<String> {
        super::check_head(root, head)?;
        if paths.is_empty() {
            return Ok(head.to_owned());
        }
        let mut file =
            tempfile::NamedTempFile::new_in(self.temp.path()).map_err(|_| WRITE_ERROR)?;
        let mut total = 0_u64;
        for path in paths {
            validate_regular(root, path, &mut total)?;
            file.write_all(path.as_bytes())
                .and_then(|()| file.write_all(&[0]))
                .map_err(|_| WRITE_ERROR)?;
        }
        self.read(root, &["read-tree", head])?;
        let source = file.path().to_str().ok_or(LINK_ERROR)?;
        self.read(
            root,
            &[
                "add",
                "-A",
                "--pathspec-file-nul",
                "--pathspec-from-file",
                source,
            ],
        )?;
        let bytes = self.read(root, &["write-tree"])?;
        let tree = std::str::from_utf8(&bytes)
            .map_err(|_| WRITE_ERROR)?
            .trim()
            .to_owned();
        commit_files::validate_commit(&tree)?;
        Ok(tree)
    }

    fn checkout(&self, path: &Path) -> Result<(String, String)> {
        ensure_idle(path)?;
        super::validate_index(path)?;
        let mapped = super::super::sync::mapped_repositories(path)?;
        let current = changes::read(path)?;
        let head = current.head.as_ref().ok_or(NO_DATA)?;
        let selected: Vec<_> = current
            .files
            .iter()
            .filter(|f| !(f.submodule || f.status == "??" && mapped.contains(&f.path)))
            .map(|f| SelectedFile {
                path: f.path.clone(),
                version: f.version.clone(),
            })
            .collect();
        let paths = if selected.is_empty() {
            vec![]
        } else {
            commit::selected_paths(&current, &selected)?
        };
        file_actions::validate_removed(path, &current.files, &paths)?;
        Ok((head.to_owned(), self.capture(path, head, &paths)?))
    }

    pub(super) fn patch(
        &self,
        root: &Path,
        from: &str,
        to: &str,
        paths: &[String],
    ) -> Result<String> {
        let mut args = vec![
            "diff",
            "--no-ext-diff",
            "--no-textconv",
            "--no-renames",
            "--no-color",
            "--src-prefix=a/",
            "--dst-prefix=b/",
            "--binary",
            "--full-index",
            from,
            to,
            "--",
        ];
        for path in paths {
            validate_path(path)?;
            args.push(path);
        }
        patch::text(self.read(root, &args)?)
    }

    fn delta(&self, root: &Path, from: &str, to: &str) -> Result<Vec<commit_files::CommitFile>> {
        let raw = self.read(
            root,
            &[
                "diff",
                "--name-status",
                "-z",
                "--no-renames",
                "--no-ext-diff",
                "--no-textconv",
                from,
                to,
                "--",
            ],
        )?;
        commit_files::parse(&raw)
    }
}

fn validate_regular(root: &Path, path: &str, total: &mut u64) -> Result<()> {
    file_actions::validate_file(root, path)?;
    match root.join(path).symlink_metadata() {
        Ok(meta) if !meta.is_file() => return Err(LINK_ERROR),
        Ok(meta) => *total = total.saturating_add(meta.len()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(_) => return Err(LINK_ERROR),
    }
    if *total > LIMIT {
        return Err(LARGE);
    }
    Ok(())
}

struct Comparison {
    store: Store,
    left: String,
    right: String,
    base: String,
    version: String,
    blocked: HashSet<String>,
    changed: HashSet<String>,
}

fn comparison(root: &Path, pair: &Pair) -> Result<Comparison> {
    super::validate_index(root)?;
    if pair.left == pair.right {
        return Err(NO_DATA);
    }
    let entries = trees::entries(root)?;
    let right_root = trees::resolve(&entries, &pair.right)?;
    let store = Store::new(root)?;
    let (right_head, right) = store.checkout(&right_root)?;
    let current = changes::read(root)?;
    let head = current.head.ok_or(NO_DATA)?;
    let base = output(root, &["merge-base", &head, &right_head])?;
    let left = if pair.left.is_empty() {
        base.clone()
    } else {
        store.checkout(&trees::resolve(&entries, &pair.left)?)?.1
    };
    let mut blocked: HashSet<_> = current
        .files
        .into_iter()
        .flat_map(|f| std::iter::once(f.path).chain(f.original_path))
        .collect();
    blocked.extend(store.delta(root, &base, &head)?.into_iter().map(|f| f.path));
    let changed = store
        .delta(root, &base, &right)?
        .into_iter()
        .map(|f| f.path)
        .collect();
    let mut hash = Sha256::new();
    for field in [
        &pair.left,
        &pair.right,
        &head,
        &left,
        &right,
        &right_head,
        &base,
    ] {
        hash.update(field.as_bytes());
        hash.update([0]);
    }
    Ok(Comparison {
        store,
        left,
        right,
        base,
        version: format!("{:x}", hash.finalize()),
        blocked,
        changed,
    })
}

impl Comparison {
    fn files(&self, root: &Path) -> Result<Vec<Delta>> {
        Ok(self
            .store
            .delta(root, &self.left, &self.right)?
            .into_iter()
            .map(|file| Delta {
                safe: !self.blocked.contains(&file.path)
                    && self.changed.contains(&file.path)
                    && file.status != "T"
                    && file_actions::validate_file(root, &file.path).is_ok(),
                status: file.status,
                path: file.path,
            })
            .collect())
    }
}

pub(super) fn files(root: &Path, pair: &Pair) -> Result<Response> {
    let data = comparison(root, pair)?;
    Ok(Response::TreeFiles {
        files: data.files(root)?,
        version: data.version,
    })
}

pub(super) fn diff(root: &Path, pair: &Pair, path: &str, version: &str) -> Result<Response> {
    let data = comparison(root, pair)?;
    if data.version != version {
        return Err(STALE);
    }
    let text = data
        .store
        .patch(root, &data.left, &data.right, &[path.to_owned()])?;
    patch::preview(text)
}

fn incoming(root: &Path, pair: &Pair, paths: &[String], version: &str) -> Result<String> {
    let data = comparison(root, pair)?;
    if version != data.version || paths.is_empty() || paths.len() > 1024 {
        return Err(STALE);
    }
    let safe: HashSet<_> = data
        .files(root)?
        .into_iter()
        .filter(|file| file.safe)
        .map(|f| f.path)
        .collect();
    if !paths.iter().all(|p| safe.contains(p)) {
        return Err(super::GitError::Workspace("client.gitExtras.keepLocal"));
    }
    data.store.patch(root, &data.base, &data.right, paths)
}

/// Show the exact base-relative patch, even when reviewing two independent attempts side by side.
pub(super) fn preview(
    root: &Path,
    pair: &Pair,
    paths: &[String],
    version: &str,
) -> Result<Response> {
    patch::preview(incoming(root, pair, paths, version)?)
}

pub(super) fn accept(
    root: &Path,
    pair: &Pair,
    paths: &[String],
    version: &str,
) -> Result<Response> {
    let data = incoming(root, pair, paths, version)?;
    patch::apply_saved(root, &data, paths)
}
