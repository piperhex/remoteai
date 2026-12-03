//! Resolve extension-origin documents against the installed, application-owned package.
#[cfg(any(windows, test))]
use super::{manifest, Error, Result};
#[cfg(any(windows, test))]
use percent_encoding::percent_decode_str;
#[cfg(any(windows, test))]
use std::path::Path;
use url::{Position, Url};

#[cfg(windows)]
pub(super) fn index_installed(root: &Path, catalog: &mut super::Catalog) -> Result<()> {
    if catalog.options_indexed {
        return Ok(());
    }
    for entry in &mut catalog.entries {
        entry.options_url = declared(&root.join(&entry.directory), &entry.id);
    }
    catalog.options_indexed = true;
    if !catalog.entries.is_empty() {
        // Existing catalogs predate options URLs. Persist once under the catalog transaction lock;
        // toolbar action refreshes can then use the cached metadata without rescanning every package.
        super::save(root, catalog)?;
    }
    Ok(())
}

/// The immutable package is also the source for installations predating options-page support.
#[cfg(any(windows, test))]
pub(super) fn declared(root: &Path, id: &str) -> Option<Url> {
    let document = manifest::document(root).ok()?;
    let relative = document["options_ui"]["page"]
        .as_str()
        .or_else(|| document["options_page"].as_str())?;
    let value = relative.strip_prefix('/').unwrap_or(relative);
    if value.starts_with('/') || value.contains('\\') || Url::parse(value).is_ok() {
        return None;
    }
    let encoded = value.split(['#', '?']).next()?;
    if percent_decode_str(encoded)
        .decode_utf8()
        .ok()?
        .split('/')
        .any(|part| part == "..")
    {
        return None;
    }
    let url = Url::parse(&format!("chrome-extension://{id}/{value}")).ok()?;
    package_page(root, id, &url).ok()?;
    Some(url)
}

pub(super) fn owns(id: &str, url: &Url) -> bool {
    url.scheme() == "chrome-extension"
        && url.host_str() == Some(id)
        && url.username().is_empty()
        && url.password().is_none()
        && url.port().is_none()
}

#[cfg(any(windows, test))]
pub(super) fn package_page(root: &Path, id: &str, url: &Url) -> Result<()> {
    if !owns(id, url) {
        return Err(Error::Invalid);
    }
    let path = percent_decode_str(url.path().strip_prefix('/').ok_or(Error::Invalid)?)
        .decode_utf8()
        .map_err(|_| Error::Invalid)?;
    if path.contains(['\\', ':']) || !manifest::child(root, &path)?.is_file() {
        return Err(Error::Invalid);
    }
    Ok(())
}

pub(super) fn matches(declared: &Url, candidate: &Url) -> bool {
    declared[..Position::AfterQuery] == candidate[..Position::AfterQuery]
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};
    use std::fs;

    #[cfg(windows)]
    #[test]
    fn previous_catalog_discovers_options_without_reimport_and_persists_them() {
        let root = tempfile::tempdir().unwrap();
        let package = root.path().join("installed");
        fs::create_dir(&package).unwrap();
        fs::write(package.join("options.html"), "old installation").unwrap();
        fs::write(
            package.join("manifest.json"),
            r#"{"options_page":"options.html"}"#,
        )
        .unwrap();
        let old = json!({"entries":[{"id":"ext","directory":"installed","pinned":true,
            "name":"Installed","version":"1","permissions":[]}]});
        fs::write(root.path().join("catalog.json"), old.to_string()).unwrap();
        let mut catalog = super::super::read(root.path()).unwrap();
        index_installed(root.path(), &mut catalog).unwrap();
        let reloaded = super::super::read(root.path()).unwrap();
        assert!(reloaded.options_indexed && reloaded.entries[0].pinned);
        assert_eq!(
            reloaded.entries[0].options_url.as_ref().unwrap().as_str(),
            "chrome-extension://ext/options.html"
        );
    }

    #[test]
    fn options_page_uses_declared_file_and_allows_its_fragment_routes() {
        let root = tempfile::tempdir().unwrap();
        fs::write(root.path().join("options page.html"), "options").unwrap();
        fs::write(root.path().join("legacy.html"), "legacy").unwrap();
        for (key, expected) in [
            (
                json!({"page":"options%20page.html", "open_in_tab":false}),
                "options%20page.html",
            ),
            (Value::Null, "legacy.html"),
        ] {
            fs::write(
                root.path().join("manifest.json"),
                json!({"options_ui":key,"options_page":"legacy.html"}).to_string(),
            )
            .unwrap();
            let options = declared(root.path(), "ext").unwrap();
            assert_eq!(options.path(), format!("/{expected}"));
            assert!(matches(&options, &options.join("#general").unwrap()));
            for invalid in ["/different.html", "?query=extra", "//another/options.html"] {
                assert!(!matches(&options, &options.join(invalid).unwrap()));
            }
        }
    }

    #[test]
    fn popup_files_are_local_and_options_require_a_real_declared_document() {
        let root = tempfile::tempdir().unwrap();
        fs::write(root.path().join("valid.html"), "ok").unwrap();
        for page in [
            "//ext/valid.html",
            "../valid.html",
            "sub/%2e%2e/valid.html",
            "https://example.org/",
            "missing.html",
            "%2Fvalid.html",
            ".",
        ] {
            fs::write(
                root.path().join("manifest.json"),
                json!({"options_page":page}).to_string(),
            )
            .unwrap();
            assert!(declared(root.path(), "ext").is_none(), "{page}");
        }
        for url in [
            "chrome-extension://other/valid.html",
            "chrome-extension://user@ext/valid.html",
            "chrome-extension://ext:9/valid.html",
            "https://ext/valid.html",
            "chrome-extension://ext/%2e%2e%2foutside",
            "chrome-extension://ext/missing.html",
        ] {
            assert!(
                package_page(root.path(), "ext", &Url::parse(url).unwrap()).is_err(),
                "{url}"
            );
        }
    }
}
