use super::{
    archive,
    assets::Asset,
    platform,
    progress::{transfer, PackageDownload, Report},
    ComputerError, InstallProgress, Result, VERSION,
};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::Read,
    path::{Path, PathBuf},
    sync::{Arc, LazyLock},
    time::Duration,
};

const MAX_ARCHIVE_BYTES: u64 = 64 * 1024 * 1024;
static DOWNLOAD: LazyLock<PackageDownload> = LazyLock::new(PackageDownload::default);

pub(super) fn directory(root: &Path) -> Result<PathBuf> {
    Ok(root.join(format!("{VERSION}-{}", platform::asset()?.target)))
}

pub(super) fn executable(root: &Path) -> Result<PathBuf> {
    Ok(directory(root)?.join(platform::asset()?.executable()))
}

pub(super) fn present(root: &Path) -> Result<bool> {
    let directory = directory(root)?;
    Ok(platform::asset()?
        .files
        .iter()
        .all(|name| directory.join(name).is_file())
        && platform::executable_present(&executable(root)?))
}

pub(super) fn ensure(app: &tauri::AppHandle, root: &Path, report: Report<'_>) -> Result<()> {
    // Automatic upgrades release the installation guard while downloading. Serialize
    // package preparation separately so simultaneous homes share one verified download.
    let download = DOWNLOAD.acquire(report)?;
    if !present(root)? {
        prepare(app, root, &|progress| {
            download.send_replace(progress);
            report(progress);
        })?;
    }
    report(InstallProgress::Configuring);
    Ok(())
}

fn prepare(app: &tauri::AppHandle, root: &Path, report: Report<'_>) -> Result<()> {
    let asset = platform::asset()?;
    let name = format!("cua-driver-rs-{VERSION}-{}", asset.target);
    let url = format!(
        "https://github.com/piperhex/remoteai/releases/download/cua-v{VERSION}/{name}{}",
        asset.suffix
    );
    let bytes = shared_download(app, &url, &asset, report)?;
    report(InstallProgress::Installing);
    fs::create_dir_all(root).map_err(|_| ComputerError::Storage)?;
    let staging = root.join(format!("staging-{}", uuid::Uuid::new_v4()));
    fs::create_dir(&staging).map_err(|_| ComputerError::Storage)?;
    let result = archive::extract(&bytes, &name, &staging, &asset).and_then(|()| {
        let destination = directory(root)?;
        // Only our fixed version directory is replaced; no user-selected paths or shared CUA install.
        if destination.exists() {
            fs::remove_dir_all(&destination).map_err(|_| ComputerError::Storage)?;
        }
        fs::rename(&staging, destination).map_err(|_| ComputerError::Storage)
    });
    if staging.exists() && fs::remove_dir_all(&staging).is_err() {
        eprintln!("Could not clean computer-use staging directory");
    }
    result
}

fn shared_download(
    app: &tauri::AppHandle,
    url: &str,
    asset: &Asset,
    report: Report<'_>,
) -> Result<Arc<Vec<u8>>> {
    let mut package =
        crate::update_peers::packages::Package::computer_use(VERSION, url, asset.digest);
    if let Some(bytes) = package
        .as_mut()
        .and_then(|package| package.read_shared(app, transfer(report)))
    {
        return Ok(bytes);
    }
    // A failed peer attempt is discarded. The origin starts its own byte count.
    let bytes = Arc::new(download(url, asset.archive_bytes, report)?);
    report(InstallProgress::Verifying);
    verify(&bytes, asset.digest)?;
    if let Some(mut package) = package {
        package.remember(app, bytes.clone());
    }
    Ok(bytes)
}

fn download(url: &str, archive_bytes: u64, report: Report<'_>) -> Result<Vec<u8>> {
    report(InstallProgress::Downloading {
        downloaded: 0,
        total: Some(archive_bytes),
    });
    let client = crate::system_proxy::apply(reqwest::blocking::Client::builder())
        .user_agent("Codex-Switch-Computer-Use")
        .connect_timeout(Duration::from_secs(20))
        .timeout(Duration::from_secs(300))
        .build()
        .map_err(|_| ComputerError::Download)?;
    let response = client
        .get(url)
        .send()
        .and_then(|response| response.error_for_status())
        .map_err(|_| ComputerError::Download)?;
    let total = response.content_length();
    read_download(response, total, archive_bytes, report)
}

fn read_download(
    reader: impl Read,
    content_length: Option<u64>,
    archive_bytes: u64,
    report: Report<'_>,
) -> Result<Vec<u8>> {
    let total = content_length.unwrap_or(archive_bytes);
    if total > MAX_ARCHIVE_BYTES {
        return Err(ComputerError::Integrity);
    }
    let mut progress = transfer(report);
    let mut bytes = Vec::new();
    let mut reader = reader.take(MAX_ARCHIVE_BYTES + 1);
    let mut chunk = [0; 64 * 1024];
    loop {
        let count = match reader.read(&mut chunk) {
            Ok(0) => break,
            Ok(count) => count,
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(_) => return Err(ComputerError::Download),
        };
        if (bytes.len() + count) as u64 > MAX_ARCHIVE_BYTES {
            return Err(ComputerError::Integrity);
        }
        bytes.extend_from_slice(&chunk[..count]);
        progress(count, Some(total));
    }
    Ok(bytes)
}

fn verify(bytes: &[u8], digest: &str) -> Result<()> {
    if format!("{:x}", Sha256::digest(bytes)) != digest {
        return Err(ComputerError::Integrity);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    #[test]
    fn streams_the_origin_and_reports_bytes_without_assuming_a_content_length() {
        let source = vec![31; 512 * 1024];
        let total = Some(source.len() as u64);
        for content_length in [total, None] {
            let events = RefCell::new(Vec::new());
            let result =
                read_download(&source[..], content_length, source.len() as u64, &|event| {
                    events.borrow_mut().push(event)
                });
            assert_eq!(result.unwrap(), source);
            let events = events.borrow();
            assert_eq!(
                events[0],
                InstallProgress::Downloading {
                    downloaded: 64 * 1024,
                    total
                }
            );
            assert!(events.contains(&InstallProgress::Downloading {
                downloaded: 256 * 1024,
                total
            }));
            assert_eq!(
                events.last(),
                Some(&InstallProgress::Downloading {
                    downloaded: 512 * 1024,
                    total
                })
            );
        }
    }

    #[test]
    fn an_interrupted_transfer_cannot_report_installation_or_completion() {
        struct Disconnect;
        impl Read for Disconnect {
            fn read(&mut self, _: &mut [u8]) -> std::io::Result<usize> {
                Err(std::io::ErrorKind::ConnectionReset.into())
            }
        }
        let events = RefCell::new(Vec::new());
        let source = (&b"partial"[..]).chain(Disconnect);
        let result = read_download(source, None, 100, &|event| events.borrow_mut().push(event));
        assert!(matches!(result, Err(ComputerError::Download)));
        assert_eq!(
            events.take(),
            [InstallProgress::Downloading {
                downloaded: 7,
                total: Some(100)
            }]
        );
    }

    #[test]
    fn rejects_oversized_archives_even_if_the_length_is_unknown() {
        for total in [Some(MAX_ARCHIVE_BYTES + 1), None] {
            assert!(matches!(
                read_download(std::io::repeat(1), total, 128, &|_| {}),
                Err(ComputerError::Integrity)
            ));
        }
    }

    #[test]
    fn rejects_modified_downloads() {
        let digest = format!("{:x}", Sha256::digest(b"original"));
        assert!(verify(b"original", &digest).is_ok());
        assert!(verify(b"changed", &digest).is_err());
    }
}
