use super::*;
use serde_json::Value;

pub(super) const RECEIPT: &str = ".remoteai-data-home";

pub(super) fn published(path: &Path, id: Uuid) -> bool {
    let marker = path.join(RECEIPT);
    fs::symlink_metadata(&marker).is_ok_and(|m| m.is_file() && m.len() == 36)
        && fs::read_to_string(marker).is_ok_and(|s| s == id.to_string())
}

impl Registry {
    pub(super) fn validate(&self, state: &Location, target: &Path) -> io::Result<PathBuf> {
        if !target.is_absolute() || !target.is_dir() {
            return Err(invalid());
        }
        let target = plain(&target.canonicalize()?);
        let mut reserved = vec![state.current.clone(), self.control.clone()];
        reserved.extend(state.history.iter().map(|h| h.path.clone()));
        if let Some(home) = dirs::home_dir() {
            reserved.push(home.join(".codex"));
        }
        if target.parent().is_none()
            || reserved.iter().any(|p| {
                let path = p
                    .canonicalize()
                    .map(|p| plain(&p))
                    .unwrap_or_else(|_| p.clone());
                overlaps(&path, &target)
            })
            || fs::read_dir(&target)?.next().is_some()
        {
            return Err(invalid());
        }
        tempfile::NamedTempFile::new_in(&target)?.close()?;
        Ok(target)
    }

    /// The app holds the shared runtime lease through its last shutdown write.
    /// Only the winning helper commits the location and relaunches the desktop.
    pub fn finish(&self, id: Uuid) -> io::Result<bool> {
        let _guard = self.guard()?;
        let mut state = self.location()?;
        let Some(job) = state.pending.clone().filter(|r| r.id == id) else {
            return Ok(false);
        };
        let lease = self.file("runtime.lock")?;
        let stopped = wait_for_exit(&lease)?;
        if !stopped {
            state.failed = true;
        } else if let Err(e) = self.install(&mut state, &job) {
            eprintln!("RemoteAI Home migration failed: {e}");
            self.forget_inventory(id);
            state.failed = true;
        }
        state.pending = None;
        self.save(&state)?;
        Ok(stopped)
    }

    pub(super) fn install(&self, state: &mut Location, job: &Request) -> io::Result<()> {
        state.check_active()?;
        let previous = PreviousHome {
            id: job.id,
            path: state.current.clone(),
        };
        if !published(&job.target, job.id) {
            self.validate(state, &job.target)?;
            self.record_history(&previous)?;
            if job.copy {
                copy::install_desktop(&state.current, &job.target, job.id)?;
            } else {
                copy::install_empty(&job.target, job.id)?;
            }
        }
        // Both receipts are required before a previous directory becomes eligible for cleanup.
        self.mark_history(&previous)?;
        state.history.push(previous);
        state.current.clone_from(&job.target);
        state.active_id = Some(job.id);
        state.failed = false;
        Ok(())
    }
}

fn wait_for_exit(lease: &File) -> io::Result<bool> {
    use std::time::{Duration, Instant};
    // A shutdown checkpoint can refuse to exit. Leave that desktop usable.
    let deadline = Instant::now() + Duration::from_secs(120);
    loop {
        match lease.try_lock() {
            Ok(()) => return Ok(true),
            Err(fs::TryLockError::WouldBlock) if Instant::now() < deadline => {
                std::thread::sleep(Duration::from_millis(100));
            }
            Err(fs::TryLockError::WouldBlock) => return Ok(false),
            Err(fs::TryLockError::Error(e)) => return Err(e),
        }
    }
}

pub(super) fn prepare_copy(
    staging: &Path,
    source: &Path,
    target: &Path,
    id: Uuid,
) -> io::Result<()> {
    for (file, pointers) in [
        ("agent-hub-home.json", &["/current", "/pending/path"][..]),
        ("settings.json", &["/codexHome"][..]),
        ("state.json", &["/localCodexPath"][..]),
    ] {
        let path = staging.join(file);
        if !path.try_exists()? {
            continue;
        }
        if !fs::symlink_metadata(&path)?.is_file() {
            return Err(invalid());
        }
        let mut data: Value = serde_json::from_slice(&fs::read(&path)?)?;
        for pointer in pointers {
            rebase(data.pointer_mut(pointer), source, target);
        }
        for field in ["codexHomes", "history"] {
            if let Some(entries) = data.get_mut(field).and_then(Value::as_array_mut) {
                for entry in entries {
                    rebase(entry.get_mut("path"), source, target);
                }
            }
        }
        save(&path, &data)?;
    }
    fs::write(staging.join(RECEIPT), id.to_string())
}

fn rebase(value: Option<&mut Value>, source: &Path, target: &Path) {
    let Some(value) = value else {
        return;
    };
    if let Some(path) = value.as_str().map(Path::new) {
        if let Ok(relative) = plain(path).strip_prefix(source) {
            *value = Value::String(target.join(relative).to_string_lossy().into_owned());
        }
    }
}
