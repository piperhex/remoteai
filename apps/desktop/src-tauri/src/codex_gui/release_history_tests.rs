use super::*;
use crate::codex_gui::releases::{
    asset_name, select_expected, store::tests::Fixture, store::Activation, Asset, UpdatePolicy,
};

fn published(version: &str) -> Release {
    let name = asset_name().unwrap();
    let url = format!("https://github.com/openai/codex/releases/download/rust-v{version}/{name}");
    Release {
        tag_name: format!("rust-v{version}"),
        assets: vec![Asset {
            name,
            size: 100,
            browser_download_url: url,
            digest: Some(format!("sha256:{}", "a".repeat(64))),
        }],
        draft: false,
        prerelease: false,
    }
}

#[test]
fn only_lists_stable_verified_packages_for_the_current_platform_in_version_order() {
    let mut draft = published("0.104.0");
    draft.draft = true;
    let mut preview = published("0.105.0");
    preview.prerelease = true;
    let mut no_digest = published("0.106.0");
    no_digest.assets[0].digest = None;
    let mut incompatible = published("0.107.0");
    incompatible.assets[0].name = "another-platform".into();
    let mut foreign = published("0.108.0");
    foreign.assets[0].browser_download_url = "https://example.invalid/file".into();
    let choices = available_versions(vec![
        published("0.99.0"),
        draft,
        preview,
        no_digest,
        incompatible,
        foreign,
        published("0.100.0"),
        published("0.99.0"),
        published("0.101.0-alpha.1"),
    ]);
    assert_eq!(choices.versions, ["0.100.0", "0.99.0"]);
    assert!(!choices.has_more);
    assert!(
        available_versions((0..PAGE_SIZE).map(|_| published("1.0.0-alpha.1")).collect()).has_more
    );
}

#[tokio::test]
async fn recent_catalog_pages_share_requests_without_caching_failures_or_other_pages() {
    let catalog = ReleaseCatalog::default();
    let failed = catalog.fetch(1, || Err(GuiError::Release)).await;
    assert!(failed.is_err());
    let (initial, other) = tokio::join!(biased;
        catalog.fetch(1, || Ok(available_versions(vec![published("1.0.0")]))),
        catalog.fetch(1, || panic!("the first request is already fetching this page")),
    );
    assert_eq!(initial.unwrap().versions, ["1.0.0"]);
    assert_eq!(other.unwrap().versions, ["1.0.0"]);
    let page = catalog
        .fetch(2, || Ok(available_versions(Vec::new())))
        .await
        .unwrap();
    assert!(page.versions.is_empty());
    let last = catalog
        .fetch(u16::MAX, || Ok(available_versions(Vec::new())))
        .await
        .unwrap();
    assert!(last.versions.is_empty());
    assert!(catalog
        .fetch(u16::MAX, || Err(GuiError::Release))
        .await
        .is_err());
}

#[test]
fn cached_versions_work_offline_and_ignore_partial_copies() {
    let fixture = Fixture::new();
    for version in ["0.100.0", "0.99.0", "staging-123", "0.101.0"] {
        fixture.package(version);
    }
    fs::write(fixture.0.join("0.101.0/.codex-installing"), "").unwrap();
    let choices = local_versions(&fixture.0).unwrap();
    assert_eq!(choices.versions, ["0.100.0", "0.99.0"]);
    ensure_exact(&fixture.0, "0.99.0", || panic!("must not contact GitHub")).unwrap();
    assert!(ensure_exact(&fixture.0, "0.101.0", || Ok(())).is_err());
    assert!(ensure_exact(&fixture.0, "../0.99.0", || panic!("invalid version")).is_err());
}

#[test]
fn a_mislabeled_package_or_missing_resources_cannot_be_selected() {
    let fixture = Fixture::new();
    for version in ["0.174.0", "0.175.0", "0.176.0"] {
        fixture.package(version);
    }
    let directory = &fixture.0;
    fs::remove_dir(directory.join("0.174.0/codex-resources")).unwrap();
    fs::copy(
        directory.join("0.176.0/codex-package.json"),
        directory.join("0.175.0/codex-package.json"),
    )
    .unwrap();
    assert_eq!(local_versions(directory).unwrap().versions, ["0.176.0"]);
    assert!(Activation::Pin.commit(directory, "0.176.0").unwrap());
    for version in ["0.174.0", "0.175.0"] {
        assert!(matches!(
            ensure_exact(directory, version, || Ok(())),
            Err(GuiError::Integrity)
        ));
        assert!(!Activation::Pin.commit(directory, version).unwrap());
    }
    assert_eq!(
        store::status(directory).unwrap().version.as_deref(),
        Some("0.176.0")
    );
}

#[test]
fn exact_pin_can_downgrade_and_ignores_newer_pending_updates_until_unpinned() {
    let fixture = Fixture::new();
    for version in ["0.99.0", "0.100.0", "0.101.0"] {
        fixture.package(version);
    }
    fixture.remember("0.100.0");
    store::activate(&fixture.0).unwrap();
    fixture.remember("0.101.0");
    assert!(Activation::Pin.commit(&fixture.0, "0.99.0").unwrap());
    let current = store::status(&fixture.0).unwrap();
    assert!(current.release.is_none());
    assert_eq!(
        current.policy,
        UpdatePolicy::Pinned {
            version: "0.99.0".into()
        }
    );
    assert_eq!(
        store::activate(&fixture.0).unwrap().version.as_deref(),
        Some("0.99.0")
    );
    assert!(!Activation::Automatic.commit(&fixture.0, "0.101.0").unwrap());
    assert!(!Activation::Import.commit(&fixture.0, "0.101.0").unwrap());
    assert!(matches!(
        store::activate_latest(&fixture.0, true),
        Err(GuiError::VersionPinned)
    ));
    assert_eq!(
        store::pending(&fixture.0).unwrap().unwrap().version,
        "0.101.0"
    );
    store::set_policy(&fixture.0, UpdatePolicy::Automatic).unwrap();
    assert!(Activation::Automatic.commit(&fixture.0, "0.101.0").unwrap());
}

#[test]
fn selection_never_substitutes_latest_and_a_failed_switch_preserves_the_prior_policy() {
    let fixture = Fixture::new();
    fixture.package("0.100.0");
    assert!(Activation::Pin.commit(&fixture.0, "0.100.0").unwrap());
    let target = "0.99.0";
    assert!(matches!(
        select_expected(published("0.101.0"), Some(target)),
        Err(GuiError::Integrity)
    ));
    assert!(ensure_exact(&fixture.0, target, || Err(GuiError::Release)).is_err());
    assert!(!Activation::Pin.commit(&fixture.0, target).unwrap());
    let current = store::status(&fixture.0).unwrap();
    assert_eq!(current.version.as_deref(), Some("0.100.0"));
    assert_eq!(
        current.policy,
        UpdatePolicy::Pinned {
            version: "0.100.0".into()
        }
    );
    ensure_exact(&fixture.0, target, || {
        fixture.package(target);
        Ok(())
    })
    .unwrap();
    assert!(Activation::Pin.commit(&fixture.0, target).unwrap());
    assert_eq!(
        store::status(&fixture.0).unwrap().version.as_deref(),
        Some(target)
    );
}

#[test]
fn older_installations_default_to_auto_and_invalid_policies_never_enable_updates() {
    let fixture = Fixture::new();
    fixture.package("0.100.0");
    let path = fixture.0.join("installed.json");
    fs::write(&path, r#"{"version":"0.100.0"}"#).unwrap();
    assert_eq!(
        store::status(&fixture.0).unwrap().policy,
        UpdatePolicy::Automatic
    );
    for value in [
        r#"{"version":"0.100.0","policy":{"mode":"bad"}}"#,
        r#"{"version":"0.100.0","policy":{"mode":"pinned","version":"0.99.0"}}"#,
        r#"{"version":"../dir","policy":{"mode":"pinned","version":"../dir"}}"#,
    ] {
        fs::write(&path, value).unwrap();
        assert!(store::activate(&fixture.0).is_err());
    }
}

fn verify_binary(directory: &Path, version: &str) {
    let result =
        std::process::Command::new(directory.join(version).join(super::super::entrypoint()))
            .env("CODEX_HOME", directory.join("home"))
            .arg("--version")
            .output()
            .unwrap();
    assert!(result.status.success());
    let reported = String::from_utf8_lossy(&result.stdout);
    assert!(reported.split_whitespace().any(|field| field == version));
    println!("{}", reported.trim());
}

pub(in crate::codex_gui::releases) fn stage_trusted_pair(fixture: &Fixture) -> [String; 2] {
    let source = std::env::var_os("CODEX_CLI_MANAGED_ROOT").unwrap();
    let source = Path::new(&source);
    let versions = local_versions(source).unwrap().versions;
    let [latest, previous, ..] = versions.as_slice() else {
        panic!("two complete installations are required");
    };
    // All writes, including the active pointer, go to the disposable installation.
    for version in [latest, previous] {
        store::stage(&fixture.0, version, &source.join(version)).unwrap();
    }
    fixture.remember(latest);
    [latest.clone(), previous.clone()]
}

#[test]
#[ignore = "requires CODEX_CLI_MANAGED_ROOT containing two trusted complete packages"]
fn verified_local_packages_can_be_pinned_and_resumed_offline() {
    let fixture = Fixture::new();
    let directory = &fixture.0;
    let [ref latest, ref previous] = stage_trusted_pair(&fixture);
    store::activate(directory).unwrap();
    store::set_policy(directory, UpdatePolicy::Paused).unwrap();
    ensure_exact(directory, previous, || panic!("offline")).unwrap();
    assert!(Activation::Pin.commit(directory, previous).unwrap());
    assert_eq!(
        store::activate(directory).unwrap().version.as_ref(),
        Some(previous)
    );
    verify_binary(directory, previous);
    store::set_policy(directory, UpdatePolicy::Automatic).unwrap();
    assert!(Activation::Automatic.commit(directory, latest).unwrap());
    assert_eq!(
        store::status(directory).unwrap().version.as_ref(),
        Some(latest)
    );
    verify_binary(directory, latest);
}

#[test]
#[ignore = "queries official Codex releases on GitHub"]
fn real_history_page_and_exact_release_agree() {
    let page = published_versions(1).unwrap();
    assert!(!page.versions.is_empty());
    let version = page.versions.last().unwrap();
    let (selected, asset) = release(&http_client().unwrap(), Some(version)).unwrap();
    assert_eq!(version, &selected);
    assert!(asset.sha256().is_some());
    println!(
        "{} compatible releases, validated {selected}",
        page.versions.len()
    );
}

#[test]
#[ignore = "downloads and verifies an official historical Codex package in a temporary directory"]
fn official_historical_package_can_be_pinned_offline() {
    use crate::codex_gui::releases::{download, unpack};
    let version = "0.175.0";
    let client = http_client().unwrap();
    let fixture = Fixture::new();
    let archive = fixture.0.join("historical.tar.gz");
    let staging = fixture.0.join("staging");
    fs::create_dir(&staging).unwrap();
    ensure_exact(&fixture.0, version, || {
        let (_, asset) = release(&client, Some(version))?;
        download(|_| {}, &client, &asset, &archive)?;
        unpack(&archive, &staging)?;
        store::stage(&fixture.0, version, &staging)
    })
    .unwrap();
    assert!(Activation::Pin.commit(&fixture.0, version).unwrap());
    assert_eq!(
        store::activate(&fixture.0).unwrap().version.as_deref(),
        Some(version)
    );
    verify_binary(&fixture.0, version);
}
