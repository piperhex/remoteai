use super::{Action, Error, Result};
#[cfg(windows)]
use std::path::Path;
use std::path::PathBuf;
use tauri::{AppHandle, Manager};
use tauri_plugin_opener::OpenerExt;

pub(super) fn record(app: &AppHandle, id: &str) -> Result<PathBuf> {
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|_| Error::Unavailable)?
        .join("browser-download-records")
        .join(format!("{id}.json")))
}

#[cfg(windows)]
pub(super) fn completed(app: AppHandle, id: String, path: PathBuf) {
    tauri::async_runtime::spawn_blocking(move || {
        if let Err(error) = save_record(&app, &id, &path) {
            eprintln!("Browser download record failed: {error}");
        }
    });
}

#[cfg(windows)]
pub(super) fn save_record(app: &AppHandle, id: &str, path: &Path) -> Result<()> {
    let record = record(app, id)?;
    write_destination(&record, path)
}

#[cfg(windows)]
fn write_destination(record: &Path, path: &Path) -> Result<()> {
    let parent = record.parent().ok_or(Error::Unavailable)?;
    std::fs::create_dir_all(parent).map_err(|_| Error::Unavailable)?;
    let value = serde_json::to_vec(path).map_err(|_| Error::Unavailable)?;
    let mut temporary = tempfile::NamedTempFile::new_in(parent).map_err(|_| Error::Unavailable)?;
    std::io::Write::write_all(&mut temporary, &value).map_err(|_| Error::Unavailable)?;
    temporary.persist(record).map_err(|_| Error::Unavailable)?;
    Ok(())
}

pub(super) fn open(app: &AppHandle, id: &str, action: Action, live: Option<PathBuf>) -> Result<()> {
    let path = match live {
        Some(path) => path,
        None => recorded_path(app, id)?,
    };
    if !path.is_file() {
        return Err(Error::Unavailable);
    }
    if matches!(action, Action::Reveal) {
        tauri_plugin_opener::reveal_item_in_dir(&path).map_err(|_| Error::Unavailable)
    } else {
        app.opener()
            .open_path(path.to_string_lossy(), None::<&str>)
            .map_err(|_| Error::Unavailable)
    }
}

fn recorded_path(app: &AppHandle, id: &str) -> Result<PathBuf> {
    let value = std::fs::read(record(app, id)?).map_err(|_| Error::Unavailable)?;
    serde_json::from_slice(&value).map_err(|_| Error::Unavailable)
}

#[cfg(windows)]
pub(crate) fn completed_icon(app: &AppHandle, id: uuid::Uuid, name: &str) -> Option<String> {
    let path = preview_path(app, id, name)?;
    path.is_file()
        .then(|| crate::file_icons::download(&path))
        .flatten()
}

pub(crate) fn preview_path(app: &AppHandle, id: uuid::Uuid, name: &str) -> Option<PathBuf> {
    let id = id.hyphenated().to_string();
    let path = recorded_path(app, &id);
    // The UI may observe completion just before the worker persists the destination.
    #[cfg(windows)]
    let path = path.or_else(|_| target(app, &id, name));
    #[cfg(not(windows))]
    let _ = name;
    path.ok()
}

#[cfg(windows)]
pub(super) fn target(app: &AppHandle, id: &str, suggested: &str) -> Result<PathBuf> {
    let name = Path::new(suggested).file_name().ok_or(Error::Invalid)?;
    // Each transfer owns a unique directory, so identical names never overwrite an existing download.
    Ok(app
        .path()
        .download_dir()
        .map_err(|_| Error::Unavailable)?
        .join("Remote AI")
        .join(id)
        .join(name))
}

/// Repair the destination mapping as well as the list entry so Open and Reveal survive a restart.
#[cfg(windows)]
pub(crate) fn restore_destination(
    app: &AppHandle,
    id: uuid::Uuid,
    name: &str,
    size: u64,
) -> Option<u64> {
    let id = id.to_string();
    let path = target(app, &id, name).ok()?;
    confirm_destination(&record(app, &id).ok()?, &path, size)
}

#[cfg(windows)]
fn confirm_destination(record: &Path, path: &Path, size: u64) -> Option<u64> {
    use std::os::windows::fs::MetadataExt;
    use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;

    // Neither a redirected UUID directory nor a temporary WebView2 download is a final file.
    let directory = path.parent()?;
    for component in [directory.parent()?, directory, path] {
        if component.symlink_metadata().ok()?.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
        {
            return None;
        }
    }
    let metadata = path.metadata().ok()?;
    if size == 0 || !metadata.is_file() || metadata.len() != size || has_partial_file(directory)? {
        return None;
    }
    let modified = metadata
        .modified()
        .ok()?
        .duration_since(std::time::UNIX_EPOCH)
        .ok()?;
    if record.try_exists().ok()? {
        let saved: PathBuf = serde_json::from_slice(&std::fs::read(record).ok()?).ok()?;
        if saved != path {
            return None;
        }
    } else {
        write_destination(record, path).ok()?;
    }
    u64::try_from(modified.as_millis()).ok()
}

#[cfg(windows)]
fn has_partial_file(directory: &Path) -> Option<bool> {
    for entry in std::fs::read_dir(directory).ok()? {
        let path = entry.ok()?.path();
        if path
            .extension()
            .is_some_and(|s| s.eq_ignore_ascii_case("crdownload"))
        {
            return Some(true);
        }
    }
    Some(false)
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn restores_only_the_exact_final_file_and_persists_its_path_for_open_and_reveal() {
        let temp = tempfile::tempdir().unwrap();
        let folder = temp
            .path()
            .join("Remote AI")
            .join(uuid::Uuid::new_v4().to_string());
        fs::create_dir_all(&folder).unwrap();
        let record = temp.path().join("archive/entry.json");
        let file = folder.join("report.xlsx");
        let partial = folder.join("report.xlsx.crdownload");
        fs::write(temp.path().join("report.xlsx"), [1; 45828]).unwrap();
        assert!(confirm_destination(&record, &file, 45828).is_none());
        fs::write(&file, b"short").unwrap();
        assert!(confirm_destination(&record, &file, 45828).is_none());
        fs::write(&file, [1; 45828]).unwrap();
        fs::write(&partial, b"pending").unwrap();
        assert!(confirm_destination(&record, &file, 45828).is_none());
        assert!(!record.exists());
        fs::remove_file(partial).unwrap();
        assert!(confirm_destination(&record, &file, 45828).is_some());
        let saved: PathBuf = serde_json::from_slice(&fs::read(&record).unwrap()).unwrap();
        assert_eq!(saved, file);
        assert!(confirm_destination(&record, &file, 45828).is_some());
        write_destination(&record, &temp.path().join("report.xlsx")).unwrap();
        assert!(confirm_destination(&record, &file, 45828).is_none());
    }
}
