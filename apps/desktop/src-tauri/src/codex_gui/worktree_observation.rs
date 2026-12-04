//! Before/after evidence is read-only. Other writers can share either kind of checkout.
mod working_changes;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    io::{self, Read},
    path::{Path, PathBuf},
    time::{Duration, Instant},
};

const MAX_FILES: usize = 32_000;
const MAX_BYTES: u64 = 256 * 1024 * 1024;
const SCAN_TIME: Duration = Duration::from_secs(4);
const MAX_RESULTS: usize = 1_000;

pub(super) struct Baseline {
    directory: PathBuf,
    files: Option<io::Result<BTreeMap<String, [u8; 32]>>>,
    working: Option<working_changes::WorkingChanges>,
}

#[derive(Serialize)]
pub(super) struct Observation {
    paths: Vec<String>,
    complete: bool,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    previews: Vec<working_changes::Preview>,
}

impl Baseline {
    pub(super) fn start(cwd: &str) -> Option<Self> {
        let directory = super::protocol::directory(cwd).ok()?;
        let root = directory
            .ancestors()
            .find(|path| path.join(".git").exists())?;
        let working = working_changes::WorkingChanges::start(&directory);
        // Linked worktrees also observe changes inside nested repositories.
        let linked = root.join(".git").is_file()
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
            });
        let files = linked.then(|| fingerprints(&directory));
        Some(Self {
            files,
            working,
            directory,
        })
    }

    pub(super) fn finish(self) -> Observation {
        let mut observed = self
            .working
            .and_then(|working| working.finish(&self.directory))
            .unwrap_or_else(|| Observation {
                paths: vec![],
                previews: vec![],
                complete: false,
            });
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
        observed
    }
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
