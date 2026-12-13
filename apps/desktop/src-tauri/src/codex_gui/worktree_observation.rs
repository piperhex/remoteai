//! Before/after evidence is read-only. Other writers can share either kind of checkout.
mod directory_files;
mod scope;
mod working_changes;
pub(super) use scope::Overlap;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    io::{self, Read},
    path::{Path, PathBuf},
    sync::Arc,
    time::{Duration, Instant},
};
use working_changes::{Budget, WorkingChanges};

const MAX_FILES: usize = 32_000;
const MAX_BYTES: u64 = 256 * 1024 * 1024;
const SCAN_TIME: Duration = Duration::from_secs(4);
const MAX_RESULTS: usize = 1_000;

pub(super) struct Baseline {
    directory: PathBuf,
    scope: Arc<scope::Scope>,
    previous: Option<Observation>,
    files: Option<io::Result<BTreeMap<String, [u8; 32]>>>,
    working: Vec<(String, Option<WorkingChanges>)>,
    complete: bool,
}

#[derive(Default, PartialEq, Serialize)]
pub(super) struct Observation {
    pub(super) paths: Vec<String>,
    complete: bool,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    previews: Vec<working_changes::Preview>,
}

impl Baseline {
    pub(super) fn start(cwd: &str) -> Option<Self> {
        let directory = super::protocol::directory(cwd).ok()?;
        let scope = scope::Scope::enter(&directory);
        let mut baseline = Self {
            directory,
            scope,
            previous: None,
            files: None,
            working: Vec::new(),
            complete: false,
        };
        if !baseline.scope.shared() {
            baseline.capture();
        }
        Some(baseline)
    }

    fn capture(&mut self) {
        let directory = &self.directory;
        let Some(root) = directory
            .ancestors()
            .find(|path| path.join(".git").exists())
        else {
            let working = WorkingChanges::start(directory, false, &mut Budget::new());
            self.working.push((String::new(), working));
            self.complete = true;
            return;
        };
        let repositories = super::git::tool::workspace_repositories(directory);
        self.complete = repositories.is_ok();
        let paths = repositories
            .map(|entries| {
                entries
                    .into_iter()
                    .filter(|entry| entry.available)
                    .map(|entry| entry.path)
                    .collect()
            })
            .unwrap_or_else(|_| vec![String::new()]);
        let mut budget = Budget::new();
        self.working = paths
            .into_iter()
            .map(|prefix| {
                let changes = WorkingChanges::start(&directory.join(&prefix), true, &mut budget);
                (prefix, changes)
            })
            .collect();
        // Linked worktrees also observe changes inside nested repositories.
        self.files = is_linked_worktree(root).then(|| fingerprints(directory));
    }

    fn skip_scan(&self) -> bool {
        self.scope.shared()
            && self
                .previous
                .as_ref()
                .is_none_or(|last| last.previews.is_empty())
    }

    pub(super) fn changed(&self) -> Option<Observation> {
        let observed = self.observe();
        match &self.previous {
            None if observed.paths.is_empty() => None,
            Some(last) if *last == observed => None,
            _ => Some(observed),
        }
    }

    pub(super) fn mark_saved(&mut self, observed: Observation) {
        self.previous = Some(observed);
    }

    pub(super) fn observe(&self) -> Observation {
        if self.skip_scan() {
            return Observation::default();
        }
        self.scope.filter(self.scan(), self.previous.as_ref())
    }

    fn scan(&self) -> Observation {
        let mut result = Observation {
            paths: vec![],
            previews: vec![],
            complete: self.complete,
        };
        let mut budget = Budget::new();
        let mut remaining = working_changes::TURN_PREVIEW;
        for (prefix, working) in &self.working {
            let root = self.directory.join(prefix);
            if root.canonicalize().ok().as_ref() != Some(&root)
                || (!prefix.is_empty() && !root.join(".git").exists())
            {
                result.complete = false;
                continue;
            }
            let Some(child) = working
                .as_ref()
                .and_then(|w| w.observe(&root, &mut budget, &mut remaining))
            else {
                result.complete = false;
                continue;
            };
            let scoped = |path: String| {
                if prefix.is_empty() {
                    path
                } else {
                    format!("{prefix}/{path}")
                }
            };
            result.complete &= child.complete;
            result.paths.extend(child.paths.into_iter().map(scoped));
            result
                .previews
                .extend(child.previews.into_iter().map(|mut file| {
                    file.path = scoped(file.path);
                    file
                }));
            if result.paths.len() >= MAX_RESULTS {
                result.complete = false;
                break;
            }
        }
        result.paths.sort();
        result.paths.truncate(MAX_RESULTS);
        result
            .previews
            .retain(|p| result.paths.binary_search(&p.path).is_ok());
        result
    }

    pub(super) fn finish(self) -> Observation {
        if self.skip_scan() {
            return Observation::default();
        }
        let mut observed = self.scan();
        if let Some(before) = self.files {
            if let Ok((before, after)) =
                before.and_then(|before| fingerprints(&self.directory).map(|after| (before, after)))
            {
                let mut paths = BTreeSet::from_iter(observed.paths);
                paths.extend(
                    before
                        .keys()
                        .chain(after.keys())
                        .filter(|key| before.get(*key) != after.get(*key))
                        .cloned(),
                );
                observed.complete &= paths.len() <= MAX_RESULTS;
                observed.paths = paths.into_iter().take(MAX_RESULTS).collect();
                observed
                    .previews
                    .retain(|preview| observed.paths.binary_search(&preview.path).is_ok());
            } else {
                observed.complete = false;
            }
        }
        self.scope.filter(observed, self.previous.as_ref())
    }
}

fn is_linked_worktree(root: &Path) -> bool {
    root.join(".git").is_file()
        && super::git::run(
            root,
            &[
                "rev-parse",
                "--path-format=absolute",
                "--git-dir",
                "--git-common-dir",
            ],
        )
        .is_ok_and(|output| {
            let layout = String::from_utf8_lossy(&output.stdout);
            let mut lines = layout.lines();
            output.status.success() && lines.next() != lines.next()
        })
}

fn fingerprints(directory: &Path) -> io::Result<BTreeMap<String, [u8; 32]>> {
    let started = Instant::now();
    let mut files = BTreeMap::new();
    let mut remaining = MAX_BYTES;
    let mut pending = vec![directory.to_owned()];
    let mut visited = BTreeSet::new();
    while let Some(root) = pending.pop() {
        if !visited.insert(root.canonicalize()?) {
            return Err(io::Error::other("Repeated repository"));
        }
        let output = super::git::run(
            &root,
            &[
                "ls-files",
                "-z",
                "--cached",
                "--others",
                "--exclude-standard",
                "--",
                ".",
            ],
        )
        .map_err(io::Error::other)?;
        if !output.status.success() {
            return Err(io::Error::other("Git listing failed"));
        }
        let names = std::str::from_utf8(&output.stdout).map_err(io::Error::other)?;
        for name in names.split_terminator('\0') {
            if started.elapsed() > SCAN_TIME || files.len() >= MAX_FILES {
                return Err(io::Error::other("Scan limit"));
            }
            let path = root.join(name);
            let metadata = match path.symlink_metadata() {
                Ok(value) => value,
                Err(error) if error.kind() == io::ErrorKind::NotFound => continue,
                Err(error) => return Err(error),
            };
            let parent = path
                .parent()
                .ok_or_else(|| io::Error::other("Invalid path"))?;
            if !parent.canonicalize()?.starts_with(directory) {
                return Err(io::Error::other("Directory changed"));
            }
            let key = path
                .strip_prefix(directory)
                .map_err(io::Error::other)?
                .to_string_lossy()
                .replace('\\', "/");
            if metadata.is_dir() && !metadata.is_symlink() {
                if path.join(".git").exists() && path.canonicalize()?.starts_with(directory) {
                    pending.push(path);
                } else {
                    return Err(io::Error::other("Directory contents unavailable"));
                }
            } else {
                files.insert(key, fingerprint(&path, &metadata, &mut remaining)?);
            }
        }
    }
    Ok(files)
}

fn fingerprint(path: &Path, metadata: &fs::Metadata, remaining: &mut u64) -> io::Result<[u8; 32]> {
    let mut hash = Sha256::new();
    if metadata.is_symlink() {
        hash.update(b"symlink");
        hash.update(fs::read_link(path)?.as_os_str().as_encoded_bytes());
    } else if metadata.is_file() && metadata.len() <= *remaining {
        hash.update(b"file");
        let mut input = fs::File::open(path)?.take(*remaining + 1);
        let size = io::copy(&mut input, &mut hash)?;
        *remaining = remaining
            .checked_sub(size)
            .ok_or_else(|| io::Error::other("Scan limit"))?;
    } else {
        return Err(io::Error::other("Unsupported file"));
    }
    Ok(hash.finalize().into())
}
