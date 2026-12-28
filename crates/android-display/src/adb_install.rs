//! Optional host-side ADB. Readers only see the tools once the staged executable has run successfully.
mod archive;

use crate::{adb, AdbInstall, Error, Result};
use archive::{package, Package, VERSION};
use parking_lot::Mutex;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Arc;
use std::thread;

use AdbInstall::{Available, Downloading, InstallFailed, Installing};

#[cfg(test)]
mod tests;

fn directory() -> Option<PathBuf> {
    // Follow the same per-user profile as SDK discovery, including redirected Windows profiles.
    #[cfg(windows)]
    let root = std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .or_else(dirs::data_local_dir);
    #[cfg(not(windows))]
    let root = dirs::data_local_dir();
    root.filter(|root| root.is_absolute()).map(|root| {
        root.join("dev.codex.switch/android-display")
            .join(format!("platform-tools-{VERSION}"))
    })
}

pub(crate) fn installed() -> Option<PathBuf> {
    executable(package()?, &directory()?)
}

fn executable(package: &Package, directory: &Path) -> Option<PathBuf> {
    package
        .files
        .iter()
        .all(|name| directory.join(name).is_file())
        .then(|| directory.join(adb::EXECUTABLE))
}

#[derive(Default)]
pub(crate) struct Installer(Arc<Mutex<AdbInstall>>);

impl Installer {
    pub fn status(&self) -> Option<AdbInstall> {
        package()?;
        directory()?;
        Some(*self.0.lock())
    }

    pub fn start(&self) -> Result<()> {
        let package = package().ok_or(Error::Unavailable)?;
        let target = directory().ok_or(Error::Unavailable)?;
        self.launch(move |status| provision(package, &target, adb::command(), status))
    }

    // Clients can leave, reconnect or retry a lost acknowledgment without starting a second download.
    fn launch<F>(&self, work: F) -> Result<()>
    where
        F: FnOnce(&Mutex<AdbInstall>) -> std::result::Result<(), AdbInstall> + Send + 'static,
    {
        let mut current = self.0.lock();
        if matches!(*current, Downloading | Installing) {
            return Ok(());
        }
        *current = Downloading;
        let status = self.0.clone();
        thread::Builder::new()
            .name("android-adb-install".into())
            .spawn(move || {
                let result = work(&status);
                *status.lock() = result.err().unwrap_or(Available);
            })
            .map_err(|_| {
                *current = InstallFailed;
                Error::Unavailable
            })?;
        Ok(())
    }
}

fn provision(
    package: &Package,
    target: &Path,
    candidate: Command,
    status: &Mutex<AdbInstall>,
) -> std::result::Result<(), AdbInstall> {
    // A different client may have installed ADB since the last device refresh.
    match adb::verify_version(candidate) {
        Ok(_) => return Ok(()),
        Err(Error::AdbMissing) => {}
        Err(_) => return Err(InstallFailed),
    }
    let bytes = package.download()?;
    *status.lock() = Installing;
    install(package, target, &bytes)
}

fn install(package: &Package, target: &Path, bytes: &[u8]) -> std::result::Result<(), AdbInstall> {
    let parent = target.parent().ok_or(InstallFailed)?;
    fs::create_dir_all(parent).map_err(|_| InstallFailed)?;
    let stage = tempfile::tempdir_in(parent).map_err(|_| InstallFailed)?;
    let tools = stage.path().join("platform-tools");
    package.extract(bytes, &tools)?;
    let path = executable(package, &tools).ok_or(InstallFailed)?;
    adb::verify_version(adb::command_at(&path)).map_err(|_| InstallFailed)?;
    if executable(package, target).is_some() {
        return Ok(());
    }
    // An incomplete installation may contain files we do not own. Keep it outside the search path.
    let previous = parent.join(format!("incomplete-{}", uuid::Uuid::new_v4().simple()));
    if target.exists() {
        fs::rename(target, &previous).map_err(|_| InstallFailed)?;
    }
    if fs::rename(&tools, target).is_err() {
        if previous.exists() && !target.exists() {
            fs::rename(&previous, target).map_err(|_| InstallFailed)?;
        }
        return Err(InstallFailed);
    }
    Ok(())
}
