use super::super::{output, run};
use super::{validate_path, GitError, Result};
use crate::codex_gui::platform::execution_path;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{fs, path::Path};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Changes {
    pub root: String,
    pub branch: Option<String>,
    pub head: Option<String>,
    #[serde(skip)]
    index_stamp: String,
    pub files: Vec<Change>,
    pub integration: Option<super::integration::Integration>,
    pub update_backup: Option<super::update_backup::Backup>,
}

impl Changes {
    /// Saving can make a file disappear from git status. Keep the next save tied to the
    /// same checkout, index, regular file and bytes even when there is no longer a row.
    pub(super) fn editor_version(&self, root: &Path, path: &str, revision: &str) -> String {
        static SESSION: std::sync::OnceLock<uuid::Uuid> = std::sync::OnceLock::new();
        let mut hash = Sha256::new();
        hash.update(SESSION.get_or_init(uuid::Uuid::new_v4).as_bytes());
        hash.update(format!(
            "{root:?}:{:?}:{:?}:{}:{path:?}:{}:{revision:?}",
            self.head,
            self.branch,
            self.index_stamp,
            stamp(&root.join(path))
        ));
        format!("edit:{:x}", hash.finalize())
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Change {
    pub path: String,
    pub original_path: Option<String>,
    pub status: String,
    pub conflict: bool,
    pub version: String,
    pub submodule: bool,
    /// Only offered by hosts that can remove an unchanged addition in the same delete operation.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub unstage_on_delete: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reference_changed: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub index_gitlink: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub worktree_gitlink: Option<String>,
}

pub(super) fn head(root: &Path) -> Option<String> {
    output(root, &["rev-parse", "--verify", "HEAD"]).ok()
}

pub(super) fn read(root: &Path) -> Result<Changes> {
    let result = run(
        root,
        // Polling must not rewrite index timestamps and invalidate pending confirmation snapshots.
        &[
            "--no-optional-locks",
            "status",
            "--porcelain=v1",
            "-z",
            "--untracked-files=all",
            "--ignore-submodules=none",
            "--find-renames",
        ],
    )?;
    if !result.status.success() {
        return Err(GitError::Repository);
    }
    let head = head(root);
    let branch = super::branches::current(root);
    let index = output(
        root,
        &["rev-parse", "--path-format=absolute", "--git-path", "index"],
    )?;
    let index_stamp = stamp(Path::new(&index));
    let metadata = super::repositories::index_metadata(root)?;
    let files = parse(&result.stdout)?
        .into_iter()
        .map(|mut file| {
            file.submodule = metadata.links.contains_key(&file.path);
            file.unstage_on_delete =
                file.status == "A " && !file.submodule && !metadata.unchecked.contains(&file.path);
            let mut hash = Sha256::new();
            if file.unstage_on_delete {
                hash.update(b"unstage-on-delete");
            }
            if file.submodule {
                file.index_gitlink = metadata.links.get(&file.path).cloned().flatten();
                hash.update(format!("{:?}", file.index_gitlink));
            }
            if file.submodule && super::repositories::initialized(root, &file.path) {
                let child_head = self::head(&root.join(&file.path));
                let recorded = output(
                    root,
                    &["rev-parse", "--verify", &format!("HEAD:{}", file.path)],
                )
                .ok();
                // A checkout can return to the old parent revision while the index still pins a
                // different one. Such a staged change must remain selectable and versioned.
                file.reference_changed =
                    Some(child_head != recorded || file.index_gitlink != recorded);
                hash.update(format!("{child_head:?}"));
                file.worktree_gitlink = child_head;
            }
            hash.update(format!(
                "{head:?}:{branch:?}:{index_stamp}:{}:{}:{}",
                file.status,
                file.path,
                stamp(&root.join(&file.path))
            ));
            if let Some(original) = &file.original_path {
                hash.update(stamp(&root.join(original)));
            }
            file.version = format!("{:x}", hash.finalize());
            file
        })
        .collect();
    Ok(Changes {
        root: execution_path(root),
        branch,
        head,
        index_stamp,
        files,
        integration: super::integration::read(root)?,
        update_backup: super::update_backup::read(root)?,
    })
}

fn stamp(path: &Path) -> String {
    match fs::symlink_metadata(path) {
        Ok(meta) => format!(
            "{}:{:?}:{:?}",
            meta.len(),
            meta.modified(),
            meta.file_type()
        ),
        Err(error) => format!("{:?}", error.kind()),
    }
}

pub(super) fn parse(bytes: &[u8]) -> Result<Vec<Change>> {
    let text = std::str::from_utf8(bytes).map_err(|_| GitError::File)?;
    let mut records = text.split('\0').filter(|line| !line.is_empty());
    let mut files = Vec::new();
    while let Some(record) = records.next() {
        if record.len() < 4 || !record.is_char_boundary(3) {
            return Err(GitError::File);
        }
        let status = &record[..2];
        let name = &record[3..];
        // Git marks an embedded untracked repository as a directory, even with -uall.
        let path = if status == "??" {
            name.strip_suffix('/').unwrap_or(name)
        } else {
            name
        };
        validate_path(path)?;
        let original_path = if status.contains(['R', 'C']) {
            let original = records.next().ok_or(GitError::File)?;
            validate_path(original)?;
            Some(original.to_owned())
        } else {
            None
        };
        files.push(Change {
            path: path.to_owned(),
            original_path,
            status: status.to_owned(),
            conflict: status.contains('U') || matches!(status, "AA" | "DD"),
            version: String::new(),
            submodule: false,
            unstage_on_delete: false,
            reference_changed: None,
            index_gitlink: None,
            worktree_gitlink: None,
        });
    }
    Ok(files)
}
