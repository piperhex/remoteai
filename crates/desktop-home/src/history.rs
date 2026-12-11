use super::*;
use sha2::{Digest, Sha256};
use std::{path::Component, time::SystemTime};

pub(super) const MARKER: &str = ".remoteai-previous-home";

#[derive(Serialize, Deserialize)]
struct Entry {
    path: PathBuf,
    directory: bool,
    size: u64,
    modified: SystemTime,
    digest: Option<String>,
    link: Option<PathBuf>,
}

fn digest(path: &Path) -> io::Result<String> {
    let mut hash = Sha256::new();
    io::copy(&mut File::open(path)?, &mut hash)?;
    Ok(format!("{:x}", hash.finalize()))
}

fn linked(meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const REPARSE_POINT: u32 = 0x400;
        meta.file_attributes() & REPARSE_POINT != 0
    }
    #[cfg(unix)]
    {
        meta.is_symlink()
    }
}

fn inspect(root: &Path, relative: &Path) -> io::Result<fs::Metadata> {
    let mut path = root.to_owned();
    let mut meta = fs::symlink_metadata(&path)?;
    if linked(&meta) {
        return Err(invalid());
    }
    for part in relative.components() {
        if !matches!(part, Component::Normal(_)) {
            return Err(invalid());
        }
        path.push(part);
        meta = fs::symlink_metadata(&path)?;
        if linked(&meta) {
            return Err(invalid());
        }
    }
    Ok(meta)
}

fn inventory(root: &Path) -> io::Result<Vec<Entry>> {
    let mut pending = vec![PathBuf::new()];
    let mut entries = vec![];
    while let Some(relative) = pending.pop() {
        for child in fs::read_dir(root.join(&relative))? {
            let path = relative.join(child?.file_name());
            let absolute = root.join(&path);
            let meta = fs::symlink_metadata(&absolute)?;
            let link = if linked(&meta) {
                Some(fs::read_link(&absolute)?)
            } else {
                None
            };
            if path == Path::new(MARKER) || !(meta.is_dir() || meta.is_file() || link.is_some()) {
                continue;
            }
            if link.is_none() && meta.is_dir() {
                pending.push(path.clone());
            }
            entries.push(Entry {
                path,
                directory: meta.is_dir(),
                size: meta.len(),
                modified: meta.modified()?,
                digest: if link.is_none() && meta.is_file() {
                    Some(digest(&absolute)?)
                } else {
                    None
                },
                link,
            });
        }
    }
    Ok(entries)
}

impl Registry {
    fn manifest(&self, id: Uuid) -> PathBuf {
        self.control.join(format!("history-{id}.json"))
    }

    pub(super) fn record_history(&self, home: &PreviousHome) -> io::Result<()> {
        inspect(&home.path, Path::new(""))?;
        if plain(&home.path.canonicalize()?) != home.path
            || fs::symlink_metadata(home.path.join(MARKER)).is_ok()
        {
            return Err(invalid());
        }
        save(&self.manifest(home.id), &inventory(&home.path)?)
    }

    pub(super) fn mark_history(&self, home: &PreviousHome) -> io::Result<()> {
        if self.verify_history(home).is_ok() {
            return Ok(());
        }
        let mut temp = tempfile::NamedTempFile::new_in(&home.path)?;
        serde_json::to_writer(temp.as_file_mut(), &home.id)?;
        temp.as_file().sync_all()?;
        temp.persist_noclobber(home.path.join(MARKER))?;
        self.verify_history(home)
    }

    pub(super) fn forget_inventory(&self, id: Uuid) {
        let _ = fs::remove_file(self.manifest(id));
    }
    pub(super) fn verify_history(&self, home: &PreviousHome) -> io::Result<()> {
        let canonical = plain(&home.path.canonicalize()?);
        if canonical != home.path || overlaps(&canonical, &plain(&self.control.canonicalize()?)) {
            return Err(invalid());
        }
        let marker = inspect(&canonical, Path::new(MARKER))?;
        if !marker.is_file() || marker.len() > 64 {
            return Err(invalid());
        }
        let id: Uuid = serde_json::from_slice(&fs::read(canonical.join(MARKER))?)?;
        if id != home.id || !self.manifest(id).is_file() {
            return Err(invalid());
        }
        Ok(())
    }

    /// Only files observed at migration time can be removed. New user files and link targets survive.
    pub fn clean(&self, id: Uuid) -> io::Result<()> {
        let _guard = self.guard()?;
        let mut state = self.location()?;
        if state.pending.is_some() {
            return Err(io::ErrorKind::WouldBlock.into());
        }
        let old = state
            .history
            .iter()
            .find(|old| old.id == id)
            .ok_or_else(invalid)?;
        self.verify_history(old)?;
        if overlaps(&old.path, &plain(&state.current.canonicalize()?)) {
            return Err(invalid());
        }
        let entries: Vec<Entry> = serde_json::from_slice(&fs::read(self.manifest(id))?)?;
        for entry in entries.into_iter().rev() {
            remove_recorded(&old.path, &entry)?;
        }
        let path = old.path.clone();
        state.history.retain(|entry| entry.id != id);
        self.save(&state)?;
        fs::remove_file(path.join(MARKER))?;
        remove_empty(&path)?;
        fs::remove_file(self.manifest(id))
    }
}

fn remove_recorded(root: &Path, entry: &Entry) -> io::Result<()> {
    if let Some(target) = &entry.link {
        return remove_link(root, entry, target);
    }
    let meta = match inspect(root, &entry.path) {
        Ok(meta) => meta,
        Err(e)
            if matches!(
                e.kind(),
                io::ErrorKind::NotFound | io::ErrorKind::InvalidInput
            ) =>
        {
            return Ok(())
        }
        Err(e) => return Err(e),
    };
    let path = root.join(&entry.path);
    if entry.directory && meta.is_dir() {
        remove_empty(&path)?;
    } else if !entry.directory
        && meta.is_file()
        && meta.len() == entry.size
        && meta.modified()? == entry.modified
        && entry.digest.as_deref() == Some(&digest(&path)?)
    {
        fs::remove_file(&path)?;
    }
    Ok(())
}

fn remove_link(root: &Path, entry: &Entry, target: &Path) -> io::Result<()> {
    let parent = entry.path.parent().ok_or_else(invalid)?;
    if inspect(root, parent).is_err() || entry.path.file_name().is_none() {
        return Ok(());
    }
    let path = root.join(&entry.path);
    let meta = match fs::symlink_metadata(&path) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(()),
        result => result?,
    };
    if linked(&meta) && meta.modified()? == entry.modified && fs::read_link(&path)? == target {
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            const DIRECTORY: u32 = 0x10;
            if meta.file_attributes() & DIRECTORY != 0 {
                return fs::remove_dir(path);
            }
        }
        fs::remove_file(path)?;
    }
    Ok(())
}

fn remove_empty(path: &Path) -> io::Result<()> {
    match fs::remove_dir(path) {
        Err(e) if e.kind() == io::ErrorKind::DirectoryNotEmpty => Ok(()),
        result => result,
    }
}
