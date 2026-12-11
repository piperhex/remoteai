use rusqlite::{Connection, DatabaseName, OpenFlags};
use std::{
    fs, io,
    io::Read,
    path::{Path, PathBuf},
};
use uuid::Uuid;

const RECEIPT: &str = ".remoteai-home-copy";

pub fn published(target: &Path, id: Uuid) -> bool {
    let receipt = target.join(RECEIPT);
    let expected = id.to_string();
    fs::symlink_metadata(&receipt).is_ok_and(|m| m.is_file() && m.len() == expected.len() as u64)
        && fs::read_to_string(receipt).is_ok_and(|value| value == expected)
}

pub fn install_agent(source: &Path, target: &Path, id: Uuid) -> io::Result<()> {
    stage_and_publish(source, target, id, false)
}

pub(crate) fn install_desktop(source: &Path, target: &Path, id: Uuid) -> io::Result<()> {
    stage_and_publish(source, target, id, true)
}

pub(crate) fn install_empty(target: &Path, id: Uuid) -> io::Result<()> {
    let staging = staging_directory(target)?;
    fs::write(
        staging.path().join(super::migration::RECEIPT),
        id.to_string(),
    )?;
    publish(staging.path(), target)
}

fn staging_directory(target: &Path) -> io::Result<tempfile::TempDir> {
    // Stage inside the selected folder so copied credentials inherit its access permissions.
    let staging = tempfile::Builder::new()
        .prefix(".remoteai-home-")
        .tempdir_in(target)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(staging.path(), fs::Permissions::from_mode(0o700))?;
    }
    Ok(staging)
}

fn stage_and_publish(source: &Path, target: &Path, id: Uuid, desktop: bool) -> io::Result<()> {
    let staging = staging_directory(target)?;
    let canonical = source.canonicalize()?;
    let plain = crate::plain(&canonical);
    let roots = CopyRoots {
        source,
        target,
        canonical: &canonical,
        plain: &plain,
        desktop,
    };
    copy_directory(&roots, source, staging.path())?;
    if desktop {
        relocate_agent_homes(staging.path(), &roots)?;
        super::migration::prepare_copy(staging.path(), source, target, id)?;
    } else {
        relocate_rollouts(staging.path(), &roots)?;
        fs::write(staging.path().join(RECEIPT), id.to_string())?;
    }
    publish(staging.path(), target)
}

fn publish(staged: &Path, target: &Path) -> io::Result<()> {
    let parent = target.parent().ok_or(io::ErrorKind::InvalidInput)?;
    let swap = tempfile::Builder::new()
        .prefix(".remoteai-publish-")
        .tempdir_in(parent)?;
    let ready = swap.path().join("data");
    fs::rename(staged, &ready)?;
    // Recheck emptiness at publication, even if the history inventory took a long time.
    fs::remove_dir(target)?;
    if let Err(error) = fs::rename(ready, target) {
        fs::create_dir_all(target)?;
        return Err(error);
    }
    Ok(())
}

struct CopyRoots<'a> {
    source: &'a Path,
    target: &'a Path,
    canonical: &'a Path,
    plain: &'a Path,
    desktop: bool,
}

impl CopyRoots<'_> {
    fn relocate(&self, path: &Path) -> Option<PathBuf> {
        let relative = path
            .strip_prefix(self.source)
            .or_else(|_| path.strip_prefix(self.canonical))
            .or_else(|_| path.strip_prefix(self.plain))
            .ok()?;
        Some(self.target.join(relative))
    }
}

fn copy_directory(roots: &CopyRoots<'_>, from: &Path, to: &Path) -> io::Result<()> {
    let agent_home = if roots.desktop {
        roots.source.join(".codex")
    } else {
        roots.source.to_owned()
    };
    for entry in fs::read_dir(from)? {
        let entry = entry?;
        let name = entry.file_name();
        // Process locks and CLI scratch executables are regenerated on startup.
        if from == roots.source
            && roots.desktop
            && matches!(
                name.to_str(),
                Some(super::history::MARKER | ".remoteai-data-home")
            )
        {
            continue;
        }
        if from == agent_home
            && matches!(
                name.to_str(),
                Some("tmp" | ".tmp" | "thread-writer-locks" | RECEIPT)
            )
        {
            continue;
        }
        let source = entry.path();
        let destination = to.join(name);
        let kind = entry.file_type()?;
        if is_link(&source, kind)? {
            copy_link(roots, &source, &destination, kind)?;
        } else if kind.is_dir() {
            fs::create_dir(&destination)?;
            copy_directory(roots, &source, &destination)?;
        } else if kind.is_file() {
            copy_file(&source, &destination)?;
        }
    }
    Ok(())
}

#[cfg(windows)]
fn is_link(path: &Path, _kind: fs::FileType) -> io::Result<bool> {
    use std::os::windows::fs::MetadataExt;
    const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
    Ok(fs::symlink_metadata(path)?.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0)
}

#[cfg(not(windows))]
fn is_link(_path: &Path, kind: fs::FileType) -> io::Result<bool> {
    Ok(kind.is_symlink())
}

fn copy_file(from: &Path, to: &Path) -> io::Result<()> {
    let name = from
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or_default();
    let database = |name: &str| name.ends_with(".sqlite") || name.ends_with(".db");
    // SQLite's snapshot includes committed WAL frames but never reuses another database's journal.
    for suffix in ["-wal", "-shm", "-journal"] {
        if let Some(base) = name.strip_suffix(suffix).filter(|base| database(base)) {
            let db = from.with_file_name(base);
            if db.is_file() && sqlite_header(&db)? {
                return Ok(());
            }
        }
    }
    if database(name) && sqlite_header(from)? {
        let db = Connection::open_with_flags(from, OpenFlags::SQLITE_OPEN_READ_ONLY)
            .map_err(io::Error::other)?;
        db.backup(DatabaseName::Main, to, None)
            .map_err(io::Error::other)?;
        fs::set_permissions(to, fs::metadata(from)?.permissions())?;
    } else {
        fs::copy(from, to)?;
    }
    Ok(())
}

fn sqlite_header(path: &Path) -> io::Result<bool> {
    let mut header = [0; 16];
    match fs::File::open(path)?.read_exact(&mut header) {
        Ok(()) => Ok(header == *b"SQLite format 3\0"),
        Err(error) if error.kind() == io::ErrorKind::UnexpectedEof => Ok(false),
        Err(error) => Err(error),
    }
}

fn copy_link(roots: &CopyRoots<'_>, from: &Path, to: &Path, _kind: fs::FileType) -> io::Result<()> {
    let link = fs::read_link(from)?;
    let target = roots.relocate(&link).unwrap_or(link);
    #[cfg(windows)]
    {
        use std::os::windows::fs::{symlink_dir, symlink_file, FileTypeExt};
        // Query the reparse point itself. Its target may be offline or inaccessible.
        if junction::get_target(from).is_ok() {
            junction::create(target, to)
        } else if _kind.is_symlink_dir() || _kind.is_dir() {
            symlink_dir(target, to)
        } else {
            symlink_file(target, to)
        }
    }
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(target, to)
    }
}

fn relocate_agent_homes(staging: &Path, roots: &CopyRoots<'_>) -> io::Result<()> {
    let mut homes = std::collections::BTreeSet::from([roots.source.join(".codex")]);
    let settings = staging.join("agent-hub-home.json");
    if fs::symlink_metadata(&settings).is_ok_and(|meta| meta.is_file()) {
        let data: serde_json::Value = serde_json::from_slice(&fs::read(settings)?)?;
        homes.extend(data["current"].as_str().map(PathBuf::from));
        if let Some(history) = data["history"].as_array() {
            homes.extend(
                history
                    .iter()
                    .filter_map(|entry| entry["path"].as_str().map(PathBuf::from)),
            );
        }
    }
    let stage = staging.canonicalize()?;
    for home in homes {
        let Some(new) = roots.relocate(&home) else {
            continue;
        };
        let relative = new.strip_prefix(roots.target).map_err(io::Error::other)?;
        let copied = stage.join(relative);
        // An external or linked Agent Hub home keeps its own index.
        if copied.canonicalize().is_ok_and(|path| path == copied) {
            relocate_rollouts(&copied, roots)?;
        }
    }
    Ok(())
}

// Copied thread indexes must resume the new rollout, even while the old folder still exists.
fn relocate_rollouts(staging: &Path, roots: &CopyRoots<'_>) -> io::Result<()> {
    for entry in fs::read_dir(staging)? {
        let entry = entry?;
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if entry.file_type()?.is_file() && name.starts_with("state_") && name.ends_with(".sqlite") {
            rewrite_index(&entry.path(), roots).map_err(io::Error::other)?;
        }
    }
    Ok(())
}

fn rewrite_index(database: &Path, roots: &CopyRoots<'_>) -> rusqlite::Result<()> {
    let mut connection = Connection::open(database)?;
    let transaction = connection.transaction()?;
    for column in ["rollout_path", "cwd"] {
        let present: bool = transaction.query_row(
            "SELECT EXISTS(SELECT 1 FROM pragma_table_info('threads') WHERE name=?1)",
            [column],
            |r| r.get(0),
        )?;
        if !present {
            continue;
        }
        let mut query = transaction.prepare(&format!(
            "SELECT id, {column} FROM threads WHERE {column} IS NOT NULL"
        ))?;
        let rows = query
            .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let mut update =
            transaction.prepare(&format!("UPDATE threads SET {column}=?1 WHERE id=?2"))?;
        for (id, path) in rows {
            if let Some(next) = roots.relocate(Path::new(&path)) {
                update.execute(rusqlite::params![next.to_string_lossy(), id])?;
            }
        }
    }
    transaction.commit()
}
