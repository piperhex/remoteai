//! Version choices come from complete local installations and official, platform-specific releases.
use super::{
    errors, http_client, prepare_package, release, root, select_asset, store, valid_version,
    AppHandle, GuiError, Path, Release, Result,
};
use serde::Serialize;
use std::{
    fs,
    time::{Duration, Instant},
};
use tauri::Manager;
use tokio::sync::Mutex;

// Official releases include all assets for every platform. Even compressed pages can be large.
const PAGE_SIZE: usize = 30;
const HISTORY_TIMEOUT: Duration = Duration::from_secs(90);
const CACHE_TTL: Duration = Duration::from_secs(10 * 60);
const CACHED_PAGES: usize = 4;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct VersionPage {
    versions: Vec<String>,
    has_more: bool,
}

/// Share concurrent lookups and retain only the small, filtered version lists.
/// Local packages and the exact metadata used for installation are always read afresh.
#[derive(Default)]
pub(super) struct ReleaseCatalog {
    recent: [Mutex<Option<(Instant, VersionPage)>>; CACHED_PAGES],
}

impl ReleaseCatalog {
    async fn fetch(
        &self,
        page: u16,
        load: impl FnOnce() -> Result<VersionPage> + Send + 'static,
    ) -> Result<VersionPage> {
        let Some(slot) = self.recent.get(usize::from(page) - 1) else {
            return tauri::async_runtime::spawn_blocking(load)
                .await
                .map_err(|_| GuiError::Release)?;
        };
        let mut cached = slot.lock().await;
        if let Some((saved, result)) = cached.as_ref() {
            if saved.elapsed() < CACHE_TTL {
                return Ok(result.clone());
            }
        }
        let result = tauri::async_runtime::spawn_blocking(load)
            .await
            .map_err(|_| GuiError::Release)??;
        *cached = Some((Instant::now(), result.clone()));
        Ok(result)
    }
}

fn sorted_versions(versions: impl Iterator<Item = String>) -> Vec<String> {
    let mut versions: Vec<_> = versions
        .filter_map(|version| semver::Version::parse(&version).ok())
        .collect();
    versions.sort_unstable_by(|a, b| b.cmp(a));
    versions.dedup();
    versions
        .into_iter()
        .map(|version| version.to_string())
        .collect()
}

fn local_versions(root: &Path) -> Result<VersionPage> {
    let entries = match fs::read_dir(root) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Ok(VersionPage {
                versions: Vec::new(),
                has_more: false,
            });
        }
        Err(error) => {
            return Err(errors::io(
                "list installed versions",
                error,
                GuiError::InstallStateRead,
            ))
        }
    };
    let versions = sorted_versions(entries.filter_map(|entry| {
        let entry = entry.ok()?;
        let version = entry.file_name().into_string().ok()?;
        (entry.file_type().ok()?.is_dir() && store::selectable(root, &version)).then_some(version)
    }));
    Ok(VersionPage {
        versions,
        has_more: false,
    })
}

fn available_versions(releases: Vec<Release>) -> VersionPage {
    let has_more = releases.len() == PAGE_SIZE;
    let versions = sorted_versions(releases.into_iter().filter_map(|item| {
        if item.prerelease {
            return None;
        }
        let (version, asset) = select_asset(item).ok()?;
        let parsed = semver::Version::parse(&version).ok()?;
        asset.sha256()?;
        (parsed.pre.is_empty() && parsed.build.is_empty()).then_some(version)
    }));
    VersionPage { versions, has_more }
}

fn published_versions(page: u16) -> Result<VersionPage> {
    let releases = http_client()?
        .get(super::RELEASE_API)
        .query(&[("page", usize::from(page)), ("per_page", PAGE_SIZE)])
        .timeout(HISTORY_TIMEOUT)
        .send()
        .and_then(|response| response.error_for_status())
        .and_then(|response| response.json())
        .map_err(|error| errors::failure("list CLI versions", &error, GuiError::Release))?;
    Ok(available_versions(releases))
}

/// Page zero is local only, so neither the network nor release rate limits block offline choices.
#[tauri::command]
pub(crate) async fn codex_gui_cli_versions(
    app: AppHandle,
    page: u16,
) -> std::result::Result<VersionPage, String> {
    if page == 0 {
        return tauri::async_runtime::spawn_blocking(move || local_versions(&root(&app)?))
            .await
            .map_err(|_| GuiError::Release.to_string())?
            .map_err(|error| error.to_string());
    }
    app.state::<super::CliUpdateState>()
        .catalog
        .fetch(page, move || published_versions(page))
        .await
        .map_err(|error| error.to_string())
}

/// An exact request never goes through the newest-candidate record, even on a failed download.
pub(super) fn prepare_exact(app: &AppHandle, version: &str) -> Result<()> {
    let directory = root(app)?;
    ensure_exact(&directory, version, || {
        let (_, asset) = release(&http_client()?, Some(version))?;
        prepare_package(app, version, &asset, false)
    })
}

fn ensure_exact(root: &Path, version: &str, download: impl FnOnce() -> Result<()>) -> Result<()> {
    if !valid_version(version) {
        return Err(GuiError::InvalidRequest);
    }
    if !store::ready(root, version) {
        download()?;
    }
    if !store::ready(root, version) {
        return Err(GuiError::InstallMissingExecutable);
    }
    if !store::selectable(root, version) {
        return Err(GuiError::Integrity);
    }
    Ok(())
}

#[cfg(test)]
#[path = "release_history_tests.rs"]
pub(super) mod tests;
