//! Persistent candidates are replaced before downloading so a failed newer download
//! can never cause an older cached update to be activated on the next launch.
use super::{
    entrypoint, errors, valid_version, CliStatus, GuiError, Installed, ReleaseInfo, Result,
    UpdatePolicy, MAX_DOWNLOAD,
};
use std::{fs, path::Path};

fn read<T: serde::de::DeserializeOwned>(path: &Path) -> Result<Option<T>> {
    match fs::read(path) {
        Ok(bytes) => serde_json::from_slice(&bytes).map(Some).map_err(|error| {
            errors::failure(
                "parse installation record",
                &error,
                GuiError::InstallStateRead,
            )
        }),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(errors::io(
            "read installation record",
            error,
            GuiError::InstallStateRead,
        )),
    }
}

pub(super) fn installed(root: &Path) -> Result<Installed> {
    let mut installed = read::<Installed>(&root.join("installed.json"))?.unwrap_or_default();
    if let UpdatePolicy::Pinned { version } = &installed.policy {
        if !valid_version(version) || installed.version.as_ref() != Some(version) {
            return Err(GuiError::InstallStateRead);
        }
    }
    installed.version = installed.version.filter(|version| ready(root, version));
    Ok(installed)
}

/// Publish the version and its update preference in one atomic record under the metadata guard.
pub(super) fn set_policy(root: &Path, policy: UpdatePolicy) -> Result<()> {
    let mut active = installed(root)?;
    if let UpdatePolicy::Pinned { version } = &policy {
        if !ready(root, version) {
            return Err(GuiError::VersionUnavailable);
        }
        active.version = Some(version.clone());
    }
    active.policy = policy;
    write_record(&root.join("installed.json"), &active)
}

/// Return cached update information without contacting the release server.
pub(super) fn status(root: &Path) -> Result<CliStatus> {
    let Installed { version, policy } = installed(root)?;
    let release = match policy {
        UpdatePolicy::Pinned { .. } => None,
        _ => pending(root)?.filter(|candidate| {
            version
                .as_deref()
                .is_none_or(|installed| newer(&candidate.version, installed))
        }),
    };
    Ok(CliStatus {
        version,
        release,
        policy,
    })
}

pub(super) fn ready(root: &Path, version: &str) -> bool {
    valid_version(version)
        && fs::symlink_metadata(root.join(version)).is_ok_and(|entry| entry.is_dir())
        && super::publish_package::ready(&root.join(version))
}

/// Directory names alone are not a reliable identity for a previously downloaded release.
pub(super) fn selectable(root: &Path, version: &str) -> bool {
    if !ready(root, version) {
        return false;
    }
    let package = root.join(version);
    ["bin", "codex-path", "codex-resources"]
        .iter()
        .all(|dir| fs::symlink_metadata(package.join(dir)).is_ok_and(|entry| entry.is_dir()))
        && [entrypoint(), "codex-package.json"].iter().all(|file| {
            fs::symlink_metadata(package.join(file))
                .is_ok_and(|entry| entry.is_file() && entry.len() > 0)
        })
        && super::manual::package_version(&package).is_ok_and(|found| found == version)
}

/// Publish under the package guard; copying must not hold the metadata guard.
pub(super) fn stage(root: &Path, version: &str, staging: &Path) -> Result<()> {
    if !valid_version(version) || !staging.join(entrypoint()).is_file() {
        return Err(GuiError::Integrity);
    }
    let destination = root.join(version);
    if !ready(root, version) {
        super::publish_package::directory(staging, &destination)?;
    }
    if !ready(root, version) {
        return Err(errors::invalid(
            "verify installed package",
            "existing version has no executable",
            GuiError::InstallMissingExecutable,
        ));
    }
    Ok(())
}

pub(super) fn pending(root: &Path) -> Result<Option<ReleaseInfo>> {
    let Some(mut candidate) = read::<ReleaseInfo>(&root.join("pending.json"))? else {
        return Ok(None);
    };
    if !valid_version(&candidate.version) || candidate.size > MAX_DOWNLOAD {
        return Err(GuiError::Integrity);
    }
    candidate.ready = ready(root, &candidate.version);
    Ok(Some(candidate))
}

pub(super) fn newer(candidate: &str, current: &str) -> bool {
    match (
        semver::Version::parse(candidate),
        semver::Version::parse(current),
    ) {
        (Ok(candidate), Ok(current)) => candidate.cmp_precedence(&current).is_gt(),
        _ => false,
    }
}

/// Call while holding the metadata guard; network requests must happen beforehand.
pub(super) fn remember(root: &Path, mut candidate: ReleaseInfo) -> Result<ReleaseInfo> {
    let current = installed(root)?;
    if matches!(current.policy, UpdatePolicy::Pinned { .. }) {
        return Err(GuiError::VersionPinned);
    }
    if let Some(pending) = pending(root)? {
        if !newer(&candidate.version, &pending.version) {
            candidate = pending;
        }
    }
    if let Some(version) = current.version {
        if !newer(&candidate.version, &version) {
            return Ok(ReleaseInfo {
                version,
                size: 0,
                ready: false,
            });
        }
    }
    candidate.ready = ready(root, &candidate.version);
    write_record(&root.join("pending.json"), &candidate)?;
    Ok(candidate)
}

/// Activation only changes the pointer after a complete, verified package exists.
pub(super) fn activate(root: &Path) -> Result<Installed> {
    activate_latest(root, false)
}

/// A manual update can advance a paused installation, but must preserve the pause.
pub(super) fn activate_latest(root: &Path, manual: bool) -> Result<Installed> {
    let current = installed(root)?;
    match current.policy {
        UpdatePolicy::Pinned { .. } if manual => return Err(GuiError::VersionPinned),
        UpdatePolicy::Automatic => {}
        UpdatePolicy::Paused if manual => {}
        _ => return Ok(current),
    }
    let Some(candidate) = pending(root)? else {
        return Ok(current);
    };
    if !candidate.ready
        || current
            .version
            .as_deref()
            .is_some_and(|v| !newer(&candidate.version, v))
    {
        return Ok(current);
    }
    let installed = Installed {
        version: Some(candidate.version),
        policy: current.policy,
    };
    write_record(&root.join("installed.json"), &installed)?;
    Ok(installed)
}

fn write_record(path: &Path, value: &impl serde::Serialize) -> Result<()> {
    let parent = path.parent().ok_or(GuiError::InstallStateWrite)?;
    fs::create_dir_all(parent).map_err(|error| {
        errors::io("create record directory", error, GuiError::InstallDirectory)
    })?;
    let mut temporary = tempfile::NamedTempFile::new_in(parent).map_err(|error| {
        errors::io(
            "create installation record",
            error,
            GuiError::InstallStateWrite,
        )
    })?;
    let bytes = serde_json::to_vec_pretty(value).map_err(|error| {
        errors::failure(
            "serialize installation record",
            &error,
            GuiError::InstallStateWrite,
        )
    })?;
    std::io::Write::write_all(&mut temporary, &bytes).map_err(|error| {
        errors::io(
            "write installation record",
            error,
            GuiError::InstallStateWrite,
        )
    })?;
    temporary.persist(path).map_err(|error| {
        errors::io(
            "save installation record",
            error.error,
            GuiError::InstallStateWrite,
        )
    })?;
    Ok(())
}

#[derive(Clone, Copy, Eq, PartialEq)]
pub(super) enum Activation {
    Automatic,
    Import,
    Pin,
}

impl Activation {
    pub(super) fn candidate(self, root: &Path, expected: &str) -> Result<bool> {
        if self == Self::Pin {
            return Ok(selectable(root, expected));
        }
        let current = installed(root)?;
        let allowed = current.policy == UpdatePolicy::Automatic
            || (self == Self::Import && current.policy == UpdatePolicy::Paused);
        Ok(allowed
            && current
                .version
                .as_deref()
                .is_some_and(|version| newer(expected, version))
            && pending(root)?
                .is_some_and(|candidate| candidate.ready && candidate.version == expected))
    }

    /// Recheck under the metadata guard after the replacement process completes its handshake.
    pub(super) fn commit(self, root: &Path, expected: &str) -> Result<bool> {
        if !self.candidate(root, expected)? {
            return Ok(false);
        }
        if self == Self::Pin {
            set_policy(
                root,
                UpdatePolicy::Pinned {
                    version: expected.to_owned(),
                },
            )?;
        } else {
            activate_latest(root, self == Self::Import)?;
        }
        Ok(true)
    }
}

#[cfg(test)]
#[path = "release_store_tests.rs"]
pub(super) mod tests;
