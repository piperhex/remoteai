use super::{
    files,
    models::{Candidate, Category, Error, Group, CATEGORIES},
};
use std::{
    collections::HashSet,
    fs,
    path::{Path, PathBuf},
    time::SystemTime,
};
use sysinfo::{ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};

const MAX_RECORD_BYTES: u64 = 64 * 1024;

pub(super) struct Processes {
    pub pids: HashSet<u32>,
    pub executables: Vec<PathBuf>,
    pub unknown_codex: bool,
    pub unknown_names: HashSet<String>,
}

impl Processes {
    pub fn read() -> Self {
        let mut system = System::new();
        system.refresh_processes_specifics(
            ProcessesToUpdate::All,
            true,
            ProcessRefreshKind::nothing().with_exe(UpdateKind::OnlyIfNotSet),
        );
        let unknown_names: HashSet<_> = system
            .processes()
            .values()
            .filter(|p| p.exe().is_none_or(|exe| fs::canonicalize(exe).is_err()))
            .map(|p| p.name().to_string_lossy().to_ascii_lowercase())
            .collect();
        // Windows exposes the executable name even for protected processes. Protect every
        // version containing that name; an unrelated service must not block all versions.
        // Unix process names may be truncated or changed, so retain the conservative guard.
        let unknown_codex = system.processes().is_empty()
            || unknown_names.contains("")
            || (!cfg!(windows) && unknown_names.iter().any(|name| name.contains("codex")));
        Self {
            pids: system.processes().keys().map(|pid| pid.as_u32()).collect(),
            executables: system
                .processes()
                .values()
                .filter_map(|p| p.exe().map(Path::to_path_buf))
                .collect(),
            unknown_codex,
            unknown_names,
        }
    }
}

fn record_version(root: &Path, name: &str) -> Result<Option<semver::Version>, Error> {
    let path = root.join(name);
    if !path.try_exists().map_err(|_| Error::Unavailable)? {
        return Ok(None);
    }
    let meta = files::metadata(root, &path)?;
    if !meta.is_file() || meta.len() > MAX_RECORD_BYTES {
        return Err(Error::Unavailable);
    }
    let value: serde_json::Value =
        serde_json::from_slice(&fs::read(path).map_err(|_| Error::Unavailable)?)
            .map_err(|_| Error::Unavailable)?;
    let Some(version) = value.get("version").and_then(|value| value.as_str()) else {
        return Err(Error::Unavailable);
    };
    semver::Version::parse(version)
        .map(Some)
        .map_err(|_| Error::Unavailable)
}

fn old_versions(root: &Path, processes: &Processes) -> Result<Vec<PathBuf>, Error> {
    let cli = root.join("codex-cli");
    if !cli.try_exists().map_err(|_| Error::Unavailable)? {
        return Ok(Vec::new());
    }
    files::metadata(root, &cli)?;
    if processes.unknown_codex {
        return Err(Error::Unavailable);
    }
    let current = record_version(&cli, "installed.json")?.ok_or(Error::Unavailable)?;
    let pending = record_version(&cli, "pending.json")?;
    let mut versions = Vec::new();
    for entry in fs::read_dir(&cli).map_err(|_| Error::Unavailable)? {
        let entry = entry.map_err(|_| Error::Unavailable)?;
        let Ok(version) = semver::Version::parse(&entry.file_name().to_string_lossy()) else {
            continue;
        };
        if version < current && Some(&version) != pending.as_ref() {
            versions.push((version, entry.path()));
        }
    }
    versions.sort_by(|left, right| right.0.cmp(&left.0));
    // Keep the most recent previous version as a fallback, even when it is not running.
    Ok(versions
        .into_iter()
        .skip(1)
        .map(|(_, path)| path)
        .filter(|path| {
            !processes
                .executables
                .iter()
                .any(|exe| running_in(exe, path))
        })
        .collect())
}

fn running_in(executable: &Path, directory: &Path) -> bool {
    let Ok(directory) = fs::canonicalize(directory) else {
        return true;
    };
    fs::canonicalize(executable).map_or_else(
        |_| executable.starts_with(&directory),
        |executable| executable.starts_with(&directory),
    )
}

fn temporary(name: &str, processes: &Processes) -> bool {
    let Some((stem, suffix)) = name.split_once(".tmp-") else {
        return false;
    };
    if !["settings", "interface-language", "cloud-auth"].contains(&stem) {
        return false;
    }
    let Some((pid, counter)) = suffix.split_once('-') else {
        return false;
    };
    let Ok(pid) = pid.parse::<u32>() else {
        return false;
    };
    !processes.pids.contains(&pid)
        && !counter.is_empty()
        && counter.bytes().all(|byte| byte.is_ascii_digit())
}

fn simple_files(
    root: &Path,
    processes: &Processes,
    now: SystemTime,
) -> Result<Vec<Candidate>, Error> {
    let mut found = Vec::new();
    for entry in fs::read_dir(root).map_err(|_| Error::Unavailable)? {
        let entry = entry.map_err(|_| Error::Unavailable)?;
        if temporary(&entry.file_name().to_string_lossy(), processes) {
            let item = files::candidate(root, &entry.path(), Category::Temporary)?;
            if !item.directory && files::old(&files::metadata(root, &item.path)?, now) {
                found.push(item);
            }
        }
    }
    let log = root.join("logs/local-proxy-diagnostics.jsonl.old");
    if log.try_exists().map_err(|_| Error::Unavailable)? {
        let item = files::candidate(root, &log, Category::Logs)?;
        if !item.directory && files::old(&files::metadata(root, &log)?, now) {
            found.push(item);
        }
    }
    Ok(found)
}

pub(super) fn collect(
    root: &Path,
    processes: &Processes,
) -> Result<(Vec<Candidate>, Vec<Group>), Error> {
    files::metadata(root, root)?;
    let now = SystemTime::now();
    let mut found = simple_files(root, processes, now)?;
    let mut skipped = 0;
    match old_versions(root, processes) {
        Ok(versions) => {
            for path in versions {
                match files::version_tree(root, &path, now) {
                    Ok(items) if !contains_unknown_process(&items, processes) => {
                        found.extend(items)
                    }
                    _ => skipped += 1,
                }
            }
        }
        Err(_) => skipped += 1,
    }
    let groups = CATEGORIES
        .into_iter()
        .map(|id| Group {
            id,
            bytes: found
                .iter()
                .filter(|item| item.category == id)
                .map(|item| item.bytes)
                .sum(),
            files: found
                .iter()
                .filter(|item| item.category == id && !item.directory)
                .count() as u64,
            skipped: if id == Category::OldCli { skipped } else { 0 },
        })
        .collect();
    Ok((found, groups))
}

fn contains_unknown_process(items: &[Candidate], processes: &Processes) -> bool {
    items.iter().filter(|item| !item.directory).any(|item| {
        item.path.file_name().is_some_and(|name| {
            processes
                .unknown_names
                .contains(&name.to_string_lossy().to_ascii_lowercase())
        })
    })
}
