//! Project filename search with bounded results. Never traverse symbolic links or junctions.
use super::{execution_path, GuiError, Result};
use serde::Serialize;
use serde_json::{json, Value};
use std::{
    collections::VecDeque,
    fs,
    path::{Path, PathBuf},
    time::{Duration, Instant},
};

const MAX_RESULTS: usize = 50;
const MAX_SCANNED: usize = 40_000;
const MAX_DEPTH: usize = 32;
const SEARCH_BUDGET: Duration = Duration::from_millis(750);
const EXCLUDED_DIRECTORIES: &[&str] = &[".git", ".svn", "node_modules"];
const GENERATED_DIRECTORIES: &[&str] = &["target", "dist", ".next", ".cache", ".codex-tmp"];
const DEFERRED_DIRECTORIES: &[&str] = &[
    ".git",
    ".svn",
    "node_modules",
    ".codex-tmp",
    ".cache",
    ".next",
    ".workspace",
    "vendor",
];

#[path = "project_file_search_sessions.rs"]
mod sessions;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SearchEntry {
    name: String,
    path: String,
    directory: bool,
    relative_path: String,
}

struct SearchState {
    pending: VecDeque<(PathBuf, usize)>,
    deferred: VecDeque<(PathBuf, usize)>,
    active: Option<(fs::ReadDir, usize)>,
    matches: Vec<SearchEntry>,
    truncated: bool,
    all_directories: bool,
}

pub(super) fn search(
    root: &Path,
    query: &str,
    all_directories: bool,
    cursor: Option<&str>,
) -> Result<Value> {
    let root = search_root(root, query)?;
    let query = query.replace('\\', "/").to_lowercase();
    if cursor.is_some() && !all_directories {
        return Err(GuiError::ProjectFiles);
    }
    let mut state = match cursor {
        Some(cursor) => sessions::take(cursor, &root, &query)?,
        None => SearchState::new(root.clone(), all_directories),
    };
    state.scan(&root, &query, MAX_SCANNED);
    let continuing = all_directories && state.has_pending() && state.matches.len() < MAX_RESULTS;
    state.truncated |= !continuing && state.has_pending();
    state
        .matches
        .sort_by_key(|item| (!item.directory, item.relative_path.to_lowercase()));
    let mut response = json!({ "directory": execution_path(&root), "parent": null,
        "entries": state.matches, "truncated": state.truncated || continuing });
    if continuing {
        response["searchCursor"] = sessions::store(root, query, state, cursor)?.into();
    }
    Ok(response)
}

fn search_root(root: &Path, query: &str) -> Result<PathBuf> {
    if !root.is_absolute() || query.len() > 4096 || query.contains('\0') {
        return Err(GuiError::ProjectFiles);
    }
    let root = root.canonicalize().map_err(|_| GuiError::ProjectFiles)?;
    if !root.is_dir() {
        return Err(GuiError::ProjectFiles);
    }
    Ok(root)
}

impl SearchState {
    fn new(root: PathBuf, all_directories: bool) -> Self {
        Self {
            pending: VecDeque::from([(root, 0)]),
            deferred: VecDeque::new(),
            active: None,
            matches: Vec::new(),
            truncated: false,
            all_directories,
        }
    }

    fn has_pending(&self) -> bool {
        self.active.is_some() || !self.pending.is_empty() || !self.deferred.is_empty()
    }

    fn scan(&mut self, root: &Path, query: &str, limit: usize) {
        let started = Instant::now();
        for _ in 0..limit {
            if started.elapsed() >= SEARCH_BUDGET || self.matches.len() >= MAX_RESULTS {
                break;
            }
            if self.active.is_none() && !self.open_next_directory(root) {
                break;
            }
            let Some((entries, depth)) = self.active.as_mut() else {
                break;
            };
            let depth = *depth;
            let Some(entry) = entries.next() else {
                self.active = None;
                continue;
            };
            let Ok(entry) = entry else {
                self.truncated = true;
                continue;
            };
            let Some(item) = search_entry(root, &entry, self.all_directories) else {
                continue;
            };
            self.record(item, (entry.path(), depth), query);
        }
    }

    fn open_next_directory(&mut self, root: &Path) -> bool {
        while let Some((path, depth)) = self
            .pending
            .pop_front()
            .or_else(|| self.deferred.pop_front())
        {
            // A queued folder can be replaced by a link between continuation requests.
            let safe = fs::symlink_metadata(&path).is_ok_and(|metadata| !is_link(&metadata))
                && path
                    .canonicalize()
                    .is_ok_and(|resolved| resolved.starts_with(root));
            if !safe {
                self.truncated = true;
                continue;
            }
            match fs::read_dir(path) {
                Ok(entries) => {
                    self.active = Some((entries, depth));
                    return true;
                }
                Err(_) => self.truncated = true,
            }
        }
        false
    }

    fn record(&mut self, item: SearchEntry, target: (PathBuf, usize), query: &str) {
        let (path, depth) = target;
        // References prioritize source files; the browser also searches dependency and generated contents.
        if item.directory
            && (self.all_directories || !GENERATED_DIRECTORIES.contains(&item.name.as_str()))
        {
            if self.all_directories || depth < MAX_DEPTH {
                // Search project/build files first, but still visit dependencies and caches on later pages.
                let queue = if DEFERRED_DIRECTORIES.contains(&item.name.as_str()) {
                    &mut self.deferred
                } else {
                    &mut self.pending
                };
                queue.push_back((path, depth + 1));
            } else {
                self.truncated = true;
            }
        }
        if item.relative_path.to_lowercase().contains(query) {
            self.matches.push(item);
        }
    }
}

fn search_entry(root: &Path, entry: &fs::DirEntry, all_directories: bool) -> Option<SearchEntry> {
    // DirEntry reuses enumeration metadata on Windows and does not follow symlinks.
    let metadata = entry.metadata().ok()?;
    if is_link(&metadata) || (!metadata.is_file() && !metadata.is_dir()) {
        return None;
    }
    let name = entry.file_name().to_string_lossy().into_owned();
    if !all_directories && metadata.is_dir() && EXCLUDED_DIRECTORIES.contains(&name.as_str()) {
        return None;
    }
    let path = entry.path();
    let relative_path = path
        .strip_prefix(root)
        .ok()?
        .to_string_lossy()
        .replace('\\', "/");
    Some(SearchEntry {
        name,
        path: execution_path(&path),
        directory: metadata.is_dir(),
        relative_path,
    })
}

#[cfg(windows)]
fn is_link(metadata: &fs::Metadata) -> bool {
    use std::os::windows::fs::MetadataExt;
    const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
    metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
}

#[cfg(not(windows))]
fn is_link(metadata: &fs::Metadata) -> bool {
    metadata.file_type().is_symlink()
}

#[cfg(test)]
#[path = "project_file_search_tests.rs"]
mod tests;
