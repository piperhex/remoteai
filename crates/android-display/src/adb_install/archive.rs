//! Pinned stable archives from Google's Android SDK repository (channel-0).
#[cfg(test)]
mod tests;

use crate::AdbInstall::{self, DownloadFailed, InstallFailed, VerificationFailed};
use reqwest::{blocking::Client, redirect::Policy};
use sha2::{Digest, Sha256};
use std::fs::{self, File};
use std::io::{self, Cursor, Read};
use std::path::Path;
use std::time::Duration;
use zip::ZipArchive;

pub(super) const VERSION: &str = "37.0.3";
const MAX_FILE: u64 = 32 * 1024 * 1024;
const REPOSITORY: &str = "https://dl.google.com/android/repository";

pub(super) struct Package {
    platform: &'static str,
    size: u64,
    sha256: &'static str,
    pub files: &'static [&'static str],
}

const WINDOWS: Package = Package {
    platform: "win",
    size: 8_188_601,
    sha256: "89d108360a3bf2924d3bea837239edaccc22fd6ff5befd3787c4348a9fe4f09d",
    files: &[
        "adb.exe",
        "AdbWinApi.dll",
        "AdbWinUsbApi.dll",
        "NOTICE.txt",
        "source.properties",
    ],
};
const MACOS: Package = Package {
    platform: "darwin",
    size: 16_597_626,
    sha256: "df21339b9371fef9b19264404338dc686f59a88a1dce634b963da344909001d6",
    files: &[
        "adb",
        "lib64/libc++.dylib",
        "NOTICE.txt",
        "source.properties",
    ],
};
const LINUX: Package = Package {
    platform: "linux",
    size: 9_571_024,
    sha256: "214548146cadb2ca3508143d8a1d4be4c59de5bb837253e3ede89ed74cf450d1",
    files: &["adb", "lib64/libc++.so", "NOTICE.txt", "source.properties"],
};

pub(super) fn package() -> Option<&'static Package> {
    match (std::env::consts::OS, std::env::consts::ARCH) {
        ("windows", "x86_64" | "aarch64") => Some(&WINDOWS),
        ("macos", "x86_64" | "aarch64") => Some(&MACOS),
        ("linux", "x86_64") => Some(&LINUX),
        _ => None,
    }
}

impl Package {
    pub fn download(&self) -> Result<Vec<u8>, AdbInstall> {
        let url = format!(
            "{REPOSITORY}/platform-tools_r{VERSION}-{}.zip",
            self.platform
        );
        let response = Client::builder()
            .https_only(true)
            .redirect(Policy::none())
            .connect_timeout(Duration::from_secs(15))
            .timeout(Duration::from_secs(120))
            .build()
            .and_then(|client| client.get(url).send())
            .map_err(|_| DownloadFailed)?;
        if response.status() != reqwest::StatusCode::OK {
            return Err(DownloadFailed);
        }
        self.verify(response)
    }

    fn verify(&self, input: impl Read) -> Result<Vec<u8>, AdbInstall> {
        let mut bytes = Vec::with_capacity(self.size as usize);
        input
            .take(self.size + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| DownloadFailed)?;
        if bytes.len() as u64 != self.size || format!("{:x}", Sha256::digest(&bytes)) != self.sha256
        {
            return Err(VerificationFailed);
        }
        Ok(bytes)
    }

    pub fn extract(&self, bytes: &[u8], directory: &Path) -> Result<(), AdbInstall> {
        let mut archive = ZipArchive::new(Cursor::new(bytes)).map_err(|_| VerificationFailed)?;
        // Both paths are derived exclusively from the static allowlist, never from ZIP entry names.
        for name in self.files {
            let entry = archive
                .by_name(&format!("platform-tools/{name}"))
                .map_err(|_| VerificationFailed)?;
            let size = entry.size();
            if !entry.is_file() || entry.is_symlink() || !(1..=MAX_FILE).contains(&size) {
                return Err(VerificationFailed);
            }
            let target = directory.join(name);
            fs::create_dir_all(target.parent().ok_or(InstallFailed)?).map_err(|_| InstallFailed)?;
            let mut file = File::create_new(&target).map_err(|_| InstallFailed)?;
            if io::copy(&mut entry.take(size + 1), &mut file).map_err(|_| InstallFailed)? != size {
                return Err(VerificationFailed);
            }
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(directory.join("adb"), fs::Permissions::from_mode(0o700))
                .map_err(|_| InstallFailed)?;
        }
        Ok(())
    }
}
