//! Manual Git stash and named, application-owned shelves. A Git stash is addressed by its object ID.
//! Never drop an ordinal: another process or linked worktree may already have reused it.
use super::{
    actions, changes, command, commit_files, file_actions, groups, history, integration::git_path,
    output, patch, validate_name, GitError, Response, Result, SelectedFile, LARGE, LINK_ERROR,
    NO_DATA, STALE, WRITE_ERROR,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashSet,
    fs,
    path::{Path, PathBuf},
};
use uuid::Uuid;

mod restore;
mod scoped;
pub(in crate::codex_gui::git::tool) use restore::protect_apply;

const SHELF_DIR: &str = "remoteai-shelves";
const MAX_SHELF: u64 = patch::LIMIT * 6;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Input {
    head: String,
    files: Vec<SelectedFile>,
    name: String,
    keep_index: bool,
    include_untracked: bool,
}

#[derive(Serialize, Deserialize)]
pub(crate) struct Entry {
    id: String,
    date: String,
    name: String,
    pinned: bool,
}

#[derive(Serialize, Deserialize)]
struct Shelf {
    entry: Entry,
    patch: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    base: Option<String>,
}

fn shelf_dir(root: &Path) -> Result<PathBuf> {
    let dir = git_path(root, SHELF_DIR)?;
    if dir.symlink_metadata().is_ok_and(|m| !m.is_dir()) {
        return Err(LINK_ERROR);
    }
    Ok(dir)
}

fn shelf_path(root: &Path, id: &str) -> Result<PathBuf> {
    let uuid =
        Uuid::parse_str(id.strip_prefix("shelf:").ok_or(LINK_ERROR)?).map_err(|_| LINK_ERROR)?;
    Ok(shelf_dir(root)?.join(format!("{uuid}.json")))
}

fn shelf(root: &Path, id: &str) -> Result<Shelf> {
    let data = groups::load(&shelf_path(root, id)?, MAX_SHELF)?;
    let shelf: Shelf = serde_json::from_slice(&data).map_err(|_| STALE)?;
    if shelf.entry.id != id {
        return Err(STALE);
    }
    Ok(shelf)
}

fn persist(root: &Path, value: &Shelf) -> Result<()> {
    let dir = shelf_dir(root)?;
    if !dir.exists() {
        fs::create_dir(dir).map_err(|_| WRITE_ERROR)?;
    }
    let data = serde_json::to_vec(value).map_err(|_| WRITE_ERROR)?;
    if data.len() as u64 > MAX_SHELF {
        return Err(LARGE);
    }
    groups::persist(&shelf_path(root, &value.entry.id)?, &data)
}

pub(super) fn edit(root: &Path, id: &str, name: Option<String>) -> Result<Response> {
    let mut data = shelf(root, id)?;
    if let Some(name) = name {
        validate_name(&name)?;
        data.entry.name = name;
        persist(root, &data)?;
    } else {
        fs::remove_file(shelf_path(root, id)?).map_err(|_| WRITE_ERROR)?;
    }
    Ok(Response::Done)
}

fn stashes(root: &Path) -> Result<Vec<Entry>> {
    let raw = output(
        root,
        &[
            "stash",
            "list",
            "--max-count=500",
            "--format=%H%x09%aI%x09%gs",
        ],
    )?;
    let refs = output(
        root,
        &[
            "for-each-ref",
            "--format=%(objectname)",
            "refs/remoteai/update/",
        ],
    )?;
    let pinned: HashSet<_> = refs.lines().collect();
    raw.lines()
        .map(|row| {
            let mut fields = row.splitn(3, '\t');
            let id = fields.next().ok_or(STALE)?;
            commit_files::validate_commit(id)?;
            Ok(Entry {
                id: id.to_owned(),
                date: fields.next().ok_or(STALE)?.to_owned(),
                name: fields.next().unwrap_or_default().to_owned(),
                pinned: pinned.contains(id),
            })
        })
        .collect()
}

pub(super) fn list(root: &Path) -> Result<Response> {
    let mut saves = stashes(root)?;
    let dir = shelf_dir(root)?;
    if dir.exists() {
        for item in fs::read_dir(dir).map_err(|_| WRITE_ERROR)?.take(500) {
            let path = item.map_err(|_| WRITE_ERROR)?.path();
            let Some(name) = path.file_stem().and_then(|s| s.to_str()) else {
                continue;
            };
            if path.extension().is_some_and(|s| s == "json") && Uuid::parse_str(name).is_ok() {
                saves.push(shelf(root, &format!("shelf:{name}"))?.entry);
            }
        }
    }
    saves.sort_by(|a, b| b.date.cmp(&a.date));
    Ok(Response::Saves { saves })
}

fn save_shelf(root: &Path, input: Input) -> Result<Response> {
    // A flattened shelf cannot preserve an intermediate staged version. Offer real stash for it.
    if changes::read(root)?.files.iter().any(|f| {
        input.files.iter().any(|item| item.path == f.path)
            && f.status != "??"
            && !f.status.contains(' ')
    }) {
        return Err(GitError::Workspace("client.gitExtras.mixedShelf"));
    }
    let data = patch::content(root, &input.head, &input.files)?;
    patch::paths(root, &data)?;
    let entry = Entry {
        id: format!("shelf:{}", Uuid::new_v4()),
        date: chrono::Utc::now().to_rfc3339(),
        name: input.name,
        pinned: false,
    };
    persist(
        root,
        &Shelf {
            entry,
            patch: data,
            base: Some(input.head.clone()),
        },
    )?;
    // Persist first. If the user edits a file between preview and rollback, keep both copies.
    file_actions::execute(
        root,
        Some(&input.head),
        file_actions::Action::Rollback,
        &input.files,
    )?;
    Ok(Response::Done)
}

pub(super) fn save(root: &Path, input: Input, shelve: bool) -> Result<Response> {
    validate_name(&input.name)?;
    if shelve {
        if input.keep_index
            || (!input.include_untracked
                && changes::read(root)?.files.iter().any(|file| {
                    file.status == "??"
                        && input
                            .files
                            .iter()
                            .any(|selected| selected.path == file.path)
                }))
        {
            return Err(GitError::Workspace("client.gitExtras.includeNew"));
        }
        return save_shelf(root, input);
    }
    scoped::store(root, input)
}

fn content(root: &Path, id: &str) -> Result<(String, Option<String>)> {
    if id.starts_with("shelf:") {
        let saved = shelf(root, id)?;
        if let Some(hash) = &saved.base {
            commit_files::validate_commit(hash)?;
        }
        return Ok((saved.patch, saved.base));
    }
    if !stashes(root)?.iter().any(|s| s.id == id) {
        return Err(STALE);
    }
    let mut git = command(root);
    git.args([
        "stash",
        "show",
        "--include-untracked",
        "--patch",
        "--binary",
        "--full-index",
        "--no-color",
        "--no-ext-diff",
        "--no-textconv",
        "--no-renames",
        "--src-prefix=a/",
        "--dst-prefix=b/",
        id,
    ]);
    let (bytes, truncated) = history::bounded_command(git, patch::LIMIT, false)?;
    if truncated {
        return Err(LARGE);
    }
    Ok((patch::text(bytes)?, Some(format!("{id}^1"))))
}

fn sections<'a>(root: &Path, data: &'a str) -> Result<Vec<(String, &'a str)>> {
    let paths = patch::paths(root, data)?;
    let mut indices: Vec<_> = data
        .match_indices("diff --git ")
        .map(|(i, _)| i)
        .filter(|i| *i == 0 || data.as_bytes()[i - 1] == b'\n')
        .collect();
    if paths.len() != indices.len() || indices.first() != Some(&0) {
        return Err(STALE);
    }
    indices.push(data.len());
    Ok(paths
        .into_iter()
        .zip(indices.windows(2).map(|range| &data[range[0]..range[1]]))
        .collect())
}

pub(super) fn files(root: &Path, id: &str) -> Result<Response> {
    let (data, _) = content(root, id)?;
    let files = sections(root, &data)?
        .into_iter()
        .map(|(path, part)| {
            let kind = match part.lines().nth(1) {
                Some(line) if line.starts_with("new file mode ") => "A",
                Some(line) if line.starts_with("deleted file mode ") => "D",
                _ => "M",
            };
            commit_files::CommitFile {
                path,
                original_path: None,
                status: kind.into(),
            }
        })
        .collect();
    Ok(Response::Files { files })
}

pub(super) fn selected_patch(
    root: &Path,
    id: &str,
    paths: &[String],
) -> Result<(String, Option<String>)> {
    let (data, base) = content(root, id)?;
    if paths.is_empty() {
        return Ok((data, base));
    }
    let parts: Vec<_> = sections(root, &data)?
        .into_iter()
        .filter(|(name, _)| paths.contains(name))
        .map(|(_, part)| part)
        .collect();
    if parts.len() != paths.len() {
        return Err(STALE);
    }
    Ok((parts.concat(), base))
}

pub(super) fn diff(root: &Path, id: &str, path: &str) -> Result<Response> {
    let paths = if path.is_empty() {
        vec![]
    } else {
        vec![path.to_owned()]
    };
    patch::preview(selected_patch(root, id, &paths)?.0)
}

pub(super) fn apply(
    root: &Path,
    id: &str,
    paths: &[String],
    restore_index: bool,
    head: &str,
) -> Result<Response> {
    super::check_head(root, head)?;
    if !id.starts_with("shelf:") && paths.is_empty() {
        if !stashes(root)?.iter().any(|item| item.id == id) {
            return Err(STALE);
        }
        if let Some(result) = restore::original_base(root, id, head, restore_index)? {
            return Ok(result);
        }
        protect_apply(root, id, restore_index)?;
        super::check_head(root, head)?;
        let mut args = vec!["stash", "apply"];
        if restore_index {
            args.push("--index");
        }
        args.push(id);
        if !actions::run(root, &args)? {
            return Err(GitError::Workspace("client.gitExtras.stashConflict"));
        }
        return Ok(Response::Done);
    }
    if restore_index {
        return Err(STALE);
    }
    let (data, _) = selected_patch(root, id, paths)?;
    if data.is_empty() {
        return Err(NO_DATA);
    }
    let all = if paths.is_empty() {
        patch::paths(root, &data)?
    } else {
        paths.to_owned()
    };
    patch::apply_saved(root, &data, &all)
}
