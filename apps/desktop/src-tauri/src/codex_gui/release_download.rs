//! Preserve streaming origin downloads while allowing verified shared packages first.
use super::{
    download, errors, http_client, publish, AppHandle, Asset, GuiError, Path, Progress, Result,
};
use crate::update_peers::packages::Package;
use reqwest::{
    blocking::{Client, Response},
    header::{ACCEPT_ENCODING, CONTENT_RANGE, RANGE},
    StatusCode,
};
use std::io::Read;

const MAX_RESUMES: u8 = 3;

/// Continue an interrupted transfer only within the same verified download. The caller
/// keeps one file and SHA-256 hasher across responses and checks the complete archive.
pub(super) struct PackageStream<'a> {
    client: &'a Client,
    asset: &'a Asset,
    response: Response,
    resumes: u8,
}

impl<'a> PackageStream<'a> {
    pub(super) fn open(client: &'a Client, asset: &'a Asset) -> Result<Self> {
        Ok(Self {
            client,
            asset,
            response: request(client, asset, 0)?,
            resumes: 0,
        })
    }

    pub(super) fn read(&mut self, offset: u64, buffer: &mut [u8]) -> Result<usize> {
        let read = self.response.read(buffer);
        if matches!(read, Ok(0) | Err(_))
            && offset > 0
            && offset < self.asset.size
            && self.resumes < MAX_RESUMES
        {
            self.resumes += 1;
            self.response = request(self.client, self.asset, offset)?;
            return self.response.read(buffer).map_err(read_error);
        }
        read.map_err(read_error)
    }
}

fn read_error(error: std::io::Error) -> GuiError {
    errors::failure("read download response", &error, GuiError::Release)
}

fn request(client: &Client, asset: &Asset, offset: u64) -> Result<Response> {
    let mut builder = client
        .get(&asset.browser_download_url)
        .header(ACCEPT_ENCODING, "identity");
    if offset > 0 {
        builder = builder.header(RANGE, format!("bytes={offset}-"));
    }
    let response = builder
        .send()
        .and_then(Response::error_for_status)
        .map_err(|error| errors::failure("download package", &error, GuiError::Release))?;
    if offset > 0 {
        let expected = format!("bytes {offset}-{}/{}", asset.size - 1, asset.size);
        if response.status() != StatusCode::PARTIAL_CONTENT
            || response
                .headers()
                .get(CONTENT_RANGE)
                .is_none_or(|value| value != &expected)
        {
            return Err(GuiError::Integrity);
        }
    }
    Ok(response)
}

pub(super) struct Request<'a> {
    pub version: &'a str,
    pub asset: &'a Asset,
    pub silent: bool,
}

pub(super) fn shared_download(app: &AppHandle, path: &Path, request: Request<'_>) -> Result<()> {
    let Request {
        version,
        asset,
        silent,
    } = request;
    let mut package = asset.digest.as_deref().and_then(|digest| {
        Package::codex(version, &asset.browser_download_url, digest, asset.size)
    });
    if let Some(package) = &mut package {
        let mut downloaded = 0u64;
        let mut last_percent = 0;
        let bytes = package.read_shared(app, |length, _| {
            downloaded = downloaded.saturating_add(length as u64).min(asset.size);
            let percent = downloaded * 100 / asset.size.max(1);
            if percent > last_percent {
                report(app, downloaded, asset.size, silent);
                last_percent = percent;
            }
        });
        if let Some(bytes) = bytes {
            return std::fs::write(path, bytes.as_slice()).map_err(|error| {
                errors::io("write shared download", error, GuiError::InstallWrite)
            });
        }
    }
    report(app, 0, asset.size, silent);
    download(
        |progress| {
            if !silent {
                publish(app, progress);
            }
        },
        &http_client()?,
        asset,
        path,
    )?;
    if let Some(mut package) = package {
        package.remember_file(app, path);
    }
    Ok(())
}

fn report(app: &AppHandle, downloaded: u64, total: u64, silent: bool) {
    if !silent {
        publish(
            app,
            Progress {
                downloaded,
                total,
                phase: "downloading",
            },
        );
    }
}

#[cfg(test)]
#[path = "release_download_tests.rs"]
mod tests;
