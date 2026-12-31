//! Device-bound APK transfers. The caller never chooses a host path or any adb arguments.
use crate::assets::{valid_package, Catalog};
use crate::{adb, Error, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use parking_lot::Mutex;
use std::collections::{HashMap, HashSet};
use std::io::{Read, Seek, SeekFrom, Write};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tempfile::NamedTempFile;
use uuid::Uuid;

const CHUNK: usize = 192 * 1024;
const MAX_APK: u64 = 2 * 1024 * 1024 * 1024;
const MAX_UPLOADS: usize = 3;
const EXPIRE: Duration = Duration::from_secs(120);
const ZIP_HEADER: &[u8] = b"PK\x03\x04";

fn active_user(serial: &str) -> Result<u32> {
    let id = adb::execute(adb::target(serial).args(["shell", "am", "get-current-user"]))?;
    id.trim().parse().map_err(|_| Error::Unavailable)
}

fn third_party(output: &str) -> HashSet<String> {
    output
        .lines()
        .filter_map(|line| line.trim().strip_prefix("package:"))
        .filter(|name| valid_package(name))
        .map(str::to_owned)
        .collect()
}

pub(crate) fn profile(serial: &str) -> Result<(u32, HashSet<String>)> {
    let user = active_user(serial)?;
    let text = adb::execute(adb::target(serial).args([
        "shell",
        "pm",
        "list",
        "packages",
        "-3",
        "--user",
        &user.to_string(),
    ]))?;
    Ok((user, third_party(&text)))
}

pub(crate) fn check_target(serial: &str, user: u32) -> Result<()> {
    adb::online(serial)?;
    if active_user(serial)? != user {
        return Err(Error::Unavailable);
    }
    Ok(())
}

pub(crate) fn check_app(catalog: &Catalog, user: u32, package: &str) -> Result<()> {
    if !valid_package(package) || catalog.user != Some(user) {
        return Err(Error::Unavailable);
    }
    let app = catalog
        .apps
        .iter()
        .find(|item| item.package == package)
        .ok_or(Error::Unavailable)?;
    app.removable.then_some(()).ok_or(Error::SystemApp)
}

pub(crate) fn uninstall(serial: &str, user: u32, package: &str) -> Result<()> {
    // Recheck the live profile and exact package. A catalog entry may be stale or replaced.
    adb::online(serial)?;
    let (current, names) = profile(serial)?;
    if current != user || !names.contains(package) {
        return Err(Error::Unavailable);
    }
    adb::package_command(
        adb::target(serial).args([
            "shell",
            "pm",
            "uninstall",
            "--user",
            &user.to_string(),
            package,
        ]),
        Error::Uninstall,
    )
}

pub(crate) struct Upload {
    pub(crate) serial: String,
    user: u32,
    size: u64,
    written: u64,
    file: NamedTempFile,
    updated: Instant,
}

impl Upload {
    fn new(serial: String, user: u32, size: u64) -> Result<Self> {
        if size > MAX_APK {
            return Err(Error::ApkTooLarge);
        }
        if size < ZIP_HEADER.len() as u64 {
            return Err(Error::InvalidApk);
        }
        let file = tempfile::Builder::new()
            .suffix(".apk")
            .tempfile()
            .map_err(|_| Error::Transfer)?;
        Ok(Self {
            serial,
            user,
            size,
            written: 0,
            file,
            updated: Instant::now(),
        })
    }

    fn write(&mut self, offset: u64, bytes: &[u8]) -> Result<()> {
        if offset > self.written || bytes.is_empty() || bytes.len() > CHUNK {
            return Err(Error::Transfer);
        }
        let end = offset + bytes.len() as u64;
        if end > self.size {
            return Err(Error::Transfer);
        }
        if offset == 0 && !bytes.starts_with(ZIP_HEADER) {
            return Err(Error::InvalidApk);
        }
        self.file
            .seek(SeekFrom::Start(offset))
            .map_err(|_| Error::Transfer)?;
        // Retransmissions of acknowledged ranges are idempotent, never overwrites.
        if offset < self.written {
            let mut previous = vec![0; bytes.len()];
            if end > self.written
                || self.file.read_exact(&mut previous).is_err()
                || previous != bytes
            {
                return Err(Error::Transfer);
            }
        } else {
            self.file.write_all(bytes).map_err(|_| Error::Transfer)?;
            self.written = end;
        }
        self.updated = Instant::now();
        Ok(())
    }

    pub(crate) fn install(&self) -> Result<()> {
        check_target(&self.serial, self.user)?;
        adb::package_command(
            adb::target(&self.serial)
                .args(["install", "-r", "--user", &self.user.to_string()])
                .arg(self.file.path()),
            Error::Install,
        )
    }
}

#[derive(Default)]
struct Pending {
    uploads: HashMap<Uuid, Upload>,
    sweeping: bool,
}

#[derive(Default)]
pub(crate) struct Uploads(Arc<Mutex<Pending>>);

impl Uploads {
    /// Sweep abandoned files even if the client disappears and no further requests arrive.
    fn sweep(&self) -> Result<()> {
        let pending = Arc::downgrade(&self.0);
        std::thread::Builder::new()
            .name("android-apk-expiry".into())
            .spawn(move || loop {
                std::thread::sleep(EXPIRE);
                let Some(pool) = pending.upgrade() else { break };
                let mut pool = pool.lock();
                pool.uploads
                    .retain(|_, upload| upload.updated.elapsed() < EXPIRE);
                if pool.uploads.is_empty() {
                    pool.sweeping = false;
                    break;
                }
            })
            .map_err(|_| Error::Transfer)?;
        Ok(())
    }

    pub(crate) fn begin(&self, serial: String, user: u32, size: u64) -> Result<Uuid> {
        let file = Upload::new(serial, user, size)?;
        let mut pool = self.0.lock();
        if pool.uploads.len() >= MAX_UPLOADS {
            return Err(Error::Transfer);
        }
        if !pool.sweeping {
            self.sweep()?;
            pool.sweeping = true;
        }
        let id = Uuid::new_v4();
        pool.uploads.insert(id, file);
        Ok(id)
    }

    pub(crate) fn write(&self, id: Uuid, offset: u64, data: String) -> Result<()> {
        if data.len() > CHUNK / 3 * 4 {
            return Err(Error::Transfer);
        }
        let bytes = STANDARD.decode(data).map_err(|_| Error::Transfer)?;
        let mut pool = self.0.lock();
        let upload = pool.uploads.get_mut(&id).ok_or(Error::Transfer)?;
        upload.write(offset, &bytes)
    }

    pub(crate) fn cancel(&self, id: Uuid) {
        self.0.lock().uploads.remove(&id);
    }

    pub(crate) fn take(&self, id: Uuid) -> Result<Upload> {
        self.0
            .lock()
            .uploads
            .remove(&id)
            .filter(|upload| upload.written == upload.size)
            .ok_or(Error::Transfer)
    }

    pub(crate) fn clear(&self) {
        self.0.lock().uploads.clear();
    }
}

#[cfg(test)]
mod tests;
