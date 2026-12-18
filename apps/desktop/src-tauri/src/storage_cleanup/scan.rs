use super::{
    files,
    models::{Candidate, Category, Error, Group, VersionPolicy, CATEGORIES},
};
use crate::codex_gui::releases;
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
        let mut unknown_names = HashSet::new();
        let mut executables = Vec::new();
        for process in system.processes().values() {
            match process.exe().and_then(|exe| fs::canonicalize(exe).ok()) {
                Some(path) => executables.push(path),
                None => {
                    unknown_names.insert(process.name().to_string_lossy().to_ascii_lowercase());
                    if let Some(path) = process.exe() {
                        executables.push(path.to_path_buf());
                    }
                }
            }
        }
        // Windows exposes the executable name even for protected processes. Protect every
        // version containing that name; an unrelated service must not block all versions.
        // Unix process names may be truncated or changed, so retain the conservative guard.
        let unknown_codex = system.processes().is_empty()
            || unknown_names.contains("")
            || (!cfg!(windows) && unknown_names.iter().any(|name| name.contains("codex")));
        Self {
            pids: system.processes().keys().map(|pid| pid.as_u32()).collect(),
            executables,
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

fn installed_package(cli: &Path, version: &semver::Version) -> bool {
    let version = version.to_string();
    let binary = cli.join(&version).join(releases::entrypoint());
    files::metadata(cli, &binary).is_ok_and(|meta| meta.is_file() && meta.len() > 0)
        && releases::package_ready(cli, &version)
}

pub(super) fn old_versions(root: &Path, policy: VersionPolicy) -> Result<Vec<PathBuf>, Error> {
    let cli = root.join("codex-cli");
    if !cli.try_exists().map_err(|_| Error::Unavailable)? {
        return Ok(Vec::new());
    }
    files::metadata(root, &cli)?;
    let current = record_version(&cli, "installed.json")?.ok_or(Error::Unavailable)?;
    if !installed_package(&cli, &current) {
        return Err(Error::Unavailable);
    }
    let pending = record_version(&cli, "pending.json")?;
    let mut versions = Vec::new();
    for entry in fs::read_dir(&cli).map_err(|_| Error::Unavailable)? {
        let entry = entry.map_err(|_| Error::Unavailable)?;
        let Ok(version) = semver::Version::parse(&entry.file_name().to_string_lossy()) else {
            continue;
        };
        if version.cmp_precedence(&current).is_lt()
            && Some(&version) != pending.as_ref()
            && installed_package(&cli, &version)
        {
            versions.push((version, entry.path()));
        }
    }
    if matches!(policy, VersionPolicy::Manual(_)) {
        // Preserve the manual cleanup page's promise to exclude the last previous package.
        versions.sort_by(|left, right| left.0.cmp(&right.0));
        versions.pop();
    }
    Ok(versions.into_iter().map(|(_, path)| path).collect())
}

fn running_in(processes: &Processes, directory: &Path) -> bool {
    let Ok(directory) = fs::canonicalize(directory) else {
        return true;
    };
    processes
        .executables
        .iter()
        .any(|exe| exe.starts_with(&directory))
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

pub(super) fn collect_versions(
    root: &Path,
    versions: Vec<PathBuf>,
    processes: &Processes,
    policy: VersionPolicy,
) -> Result<(Vec<Candidate>, u64), Error> {
    if processes.unknown_codex {
        return Err(Error::Unavailable);
    }
    let mut found = Vec::new();
    let mut skipped = 0;
    for path in versions {
        if running_in(processes, &path) {
            continue;
        }
        match files::version_tree(root, &path, policy) {
            Ok(items) if !contains_unknown_process(&items, processes) => found.extend(items),
            _ => skipped += 1,
        }
    }
    Ok((found, skipped))
}

pub(super) fn collect(
    root: &Path,
    processes: &Processes,
) -> Result<(Vec<Candidate>, Vec<Group>), Error> {
    files::metadata(root, root)?;
    let now = SystemTime::now();
    let mut found = simple_files(root, processes, now)?;
    let policy = VersionPolicy::Manual(now);
    let (versions, skipped) = old_versions(root, policy)
        .and_then(|paths| collect_versions(root, paths, processes, policy))
        .unwrap_or_else(|_| (Vec::new(), 1));
    found.extend(versions);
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
