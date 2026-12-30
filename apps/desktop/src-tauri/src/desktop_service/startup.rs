//! Refresh only an existing, enabled service; starting the app never creates a new remote-access grant.
use super::{assets, control, setup, Result, ServiceError};
use crate::computer_use::administrator::startup::Check;
use semver::Version;
use tauri::AppHandle;

/// One attempt per application launch, off the UI thread. Cancellation retries on the next launch.
pub(crate) fn start(app: &AppHandle, check: Option<Check>) {
    let version = app.package_info().version.clone();
    tauri::async_runtime::spawn(async move {
        if let Err(error) = update_installed(version, check).await {
            eprintln!("Unattended desktop startup update failed: {error}");
        }
    });
}

async fn update_installed(version: Version, check: Option<Check>) -> Result<()> {
    if !setup::supported() {
        return Ok(());
    }
    // Share serialization with manual setup. The async guard can move to the blocking installer.
    let guard = setup::CHANGES.lock().await;
    if !control::running().await? {
        return Ok(());
    }
    let snapshot = control::read().await?;
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = guard;
        if !needs_update(&snapshot, &version, assets::executable_fingerprint)? {
            return Ok(());
        }
        super::installer::source_executable()?;
        if let Some(result) = check.and_then(|check| check.update(&version)) {
            return result;
        }
        setup::elevate("--update-desktop-service", Some(&version.to_string()))
    })
    .await
    .map_err(|_| ServiceError::Unavailable)?
}

fn needs_update(
    snapshot: &control::Snapshot,
    current: &Version,
    fingerprint: impl FnOnce() -> Result<String>,
) -> Result<bool> {
    if !snapshot.permissions.enabled {
        return Ok(false);
    }
    let installed = Version::parse(&snapshot.version).map_err(|_| ServiceError::Invalid)?;
    match current.cmp_precedence(&installed) {
        std::cmp::Ordering::Greater => Ok(true),
        std::cmp::Ordering::Less => Ok(false),
        std::cmp::Ordering::Equal => Ok(snapshot.executable_fingerprint != fingerprint()?),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn snapshot(version: &str) -> control::Snapshot {
        control::Snapshot {
            version: version.into(),
            executable_fingerprint: "current-build".into(),
            permissions: crate::remote_desktop::permissions::Permissions {
                enabled: true,
                ..Default::default()
            },
            base_url: "https://example.test".into(),
            name: "Fixture".into(),
        }
    }

    #[test]
    fn checks_versions_before_hashing_and_never_downgrades() {
        let current = Version::parse("2.1.0").unwrap();
        for installed in ["2.0.0", "2.1.0-beta.1"] {
            assert!(
                needs_update(&snapshot(installed), &current, || panic!("unneeded hash")).unwrap()
            );
        }
        assert!(!needs_update(&snapshot("2.1.1"), &current, || panic!("no downgrade")).unwrap());
        assert!(
            needs_update(&snapshot("invalid"), &current, || panic!("invalid version")).is_err()
        );
    }

    #[test]
    fn same_version_only_updates_on_a_verified_build_change() {
        let current = Version::parse("2.1.0").unwrap();
        let installed = snapshot("2.1.0+rebuilt");
        assert!(!needs_update(&installed, &current, || Ok("current-build".into())).unwrap());
        assert!(needs_update(&installed, &current, || Ok("privacy-build".into())).unwrap());
        assert!(needs_update(&installed, &current, || Err(ServiceError::Setup)).is_err());
    }

    #[test]
    fn disabled_remote_access_never_requests_an_update() {
        let mut snapshot = snapshot("2.0.0");
        snapshot.permissions.enabled = false;
        let current = Version::parse("2.1.0").unwrap();
        assert!(!needs_update(&snapshot, &current, || panic!("disabled")).unwrap());
    }
}
