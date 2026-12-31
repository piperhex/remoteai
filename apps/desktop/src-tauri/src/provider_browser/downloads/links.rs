//! Only the explicit clipboard action can resolve a transfer's original HTTP address.
#[cfg(windows)]
use super::{files, windows, Error, Result, Snapshot};
#[cfg(windows)]
use crate::desktop_service::configuration::protect_for_user;
#[cfg(windows)]
use tauri::{async_runtime, AppHandle};

pub(super) fn download_url(uri: &str) -> Option<String> {
    let value = uri.split('#').next()?;
    if value.contains(['\\', '\r', '\n', '\t', ' ']) {
        return None;
    }
    let (scheme, rest) = value.split_once("://")?;
    if !matches!(scheme.to_ascii_lowercase().as_str(), "http" | "https") || rest.starts_with('/') {
        return None;
    }
    let url = url::Url::parse(value).ok()?;
    // Preserve encoding and query order, including signed URLs.
    (url.has_host() && url.username().is_empty() && url.password().is_none())
        .then(|| value.to_owned())
}

#[cfg(windows)]
pub(super) fn archive(
    app: &AppHandle,
    snapshot: &Snapshot,
) -> Option<async_runtime::JoinHandle<()>> {
    let url = snapshot.download_url.clone()?;
    let app = app.clone();
    let id = snapshot.id.clone();
    Some(async_runtime::spawn_blocking(move || {
        if store(&app, &id, url).is_err() {
            eprintln!("Could not save the browser download link");
        }
    }))
}

#[cfg(windows)]
pub(super) fn store(app: &AppHandle, id: &str, url: String) -> Result<()> {
    let path = files::record(app, id)?.with_extension("link");
    std::fs::create_dir_all(path.parent().ok_or(Error::Unavailable)?)
        .map_err(|_| Error::Unavailable)?;
    let mut bytes = zeroize::Zeroizing::new(url.into_bytes());
    let sealed = protect_for_user(&mut bytes, true).map_err(|_| Error::Unavailable)?;
    std::fs::write(path, sealed).map_err(|_| Error::Unavailable)
}

#[cfg(windows)]
pub(super) async fn resolve(app: &AppHandle, id: String) -> Result<String> {
    if let Some(link) = windows::live_link(app, id.clone()).await? {
        return Ok(link);
    }
    let app = app.clone();
    async_runtime::spawn_blocking(move || {
        let path = files::record(&app, &id)?.with_extension("link");
        let mut sealed = std::fs::read(path).map_err(|_| Error::Unavailable)?;
        let bytes = protect_for_user(&mut sealed, false).map_err(|_| Error::Unavailable)?;
        let value = std::str::from_utf8(&bytes).map_err(|_| Error::Invalid)?;
        download_url(value).ok_or(Error::Invalid)
    })
    .await
    .map_err(|_| Error::Unavailable)?
}

#[cfg(windows)]
pub(super) async fn forget(app: AppHandle, id: String) -> Result<()> {
    async_runtime::spawn_blocking(move || {
        let path = files::record(&app, &id)?.with_extension("link");
        match std::fs::remove_file(path) {
            Ok(()) => Ok(()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(_) => Err(Error::Unavailable),
        }
    })
    .await
    .map_err(|_| Error::Unavailable)?
}

#[cfg(test)]
mod tests {
    use super::download_url;
    #[test]
    fn only_original_http_downloads_have_links() {
        let url = "https://example.test/a%2Fb?signature=ab%2B3&x=2&x=1";
        assert_eq!(download_url(&format!("{url}#top")).as_deref(), Some(url));
        assert!(download_url("http://127.0.0.1:7070/file").is_some());
        for invalid in [
            "blob:https://example.test/uuid",
            "data:text/plain,hello",
            "file:///tmp/doc",
            "https://user:pass@example.test/doc",
            "https://user@example.test/doc",
            "https:///a",
            "https://",
            "https://test/a\nb",
            "not an address",
        ] {
            assert!(download_url(invalid).is_none(), "{invalid}");
        }
    }

    #[cfg(windows)]
    #[test]
    fn progress_snapshots_never_include_the_download_url() {
        let snapshot = super::Snapshot::new(
            "id".into(),
            std::path::Path::new("report.zip"),
            "https://example.test/private/report?signature=secret",
            false,
        );
        let value = serde_json::to_value(snapshot).unwrap();
        assert_eq!(value["canCopyLink"], true);
        assert_eq!(value["origin"], "https://example.test");
        assert!(!value.to_string().contains("private"));
        assert!(!value.to_string().contains("secret"));
    }
}
