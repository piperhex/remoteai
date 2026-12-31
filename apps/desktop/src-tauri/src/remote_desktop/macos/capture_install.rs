//! TCC groups apps nested in Contents/Helpers under the outer application.
//! Only an explicit local opt-in installs the signed recorder at a stable per-user path.
use std::{
    ffi::CString,
    fs::{self, DirBuilder},
    io,
    os::unix::{
        ffi::OsStrExt,
        fs::{DirBuilderExt, MetadataExt},
    },
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::Mutex,
};

const NAME: &str = "Remote AI Capture.app";
const REVISION: &str = "Contents/Resources/source.sha256";
const SIGNER: Option<&str> = option_env!("REMOTEAI_MACOS_CERT_SHA1");
static INSTALL: Mutex<()> = Mutex::new(());
type DirectoryId = (u64, u64);

pub(super) fn application() -> io::Result<PathBuf> {
    let _guard = INSTALL.lock().map_err(|_| io::ErrorKind::Other)?;
    let pin = SIGNER.ok_or(io::ErrorKind::PermissionDenied)?;
    let host = std::env::current_exe()?;
    let contents = host
        .parent()
        .and_then(Path::parent)
        .ok_or(io::ErrorKind::NotFound)?;
    let source = contents.join("Helpers").join(NAME);
    let support = dirs::data_local_dir().ok_or(io::ErrorKind::NotFound)?;
    let parent = ensure_owned_directory(support.join("dev.codex.switch"))?;
    let directory = ensure_owned_directory(parent.join("ScreenCapture"))?;
    install(&source, &directory, pin)
}

fn owned_directory(path: &Path) -> io::Result<Option<DirectoryId>> {
    let metadata = match fs::symlink_metadata(path) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        other => other?,
    };
    // SAFETY: geteuid takes no arguments and only reads the current process credentials.
    if !metadata.is_dir() || metadata.uid() != unsafe { libc::geteuid() } {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    Ok(Some((metadata.dev(), metadata.ino())))
}

fn ensure_owned_directory(path: PathBuf) -> io::Result<PathBuf> {
    if owned_directory(&path)?.is_none() {
        DirBuilder::new().mode(0o700).create(&path)?;
    }
    Ok(path)
}

fn install(source: &Path, directory: &Path, pin: &str) -> io::Result<PathBuf> {
    if pin.len() != 40 || !pin.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    // The certificate hash in an Apple code requirement uses the native 40-hex syntax.
    let requirement =
        format!(r#"=identifier "dev.codex.switch.desktop-video" and certificate leaf = H"{pin}""#);
    install_signed(source, directory, &requirement)
}

fn install_signed(source: &Path, directory: &Path, requirement: &str) -> io::Result<PathBuf> {
    let app = directory.join(NAME);
    let previous = owned_directory(&app)?;
    let revision = verified_revision(source, requirement)?;
    if previous.is_some() && verified_revision(&app, requirement)? == revision {
        return Ok(app);
    }
    let staging = tempfile::tempdir_in(directory)?;
    let next = staging.path().join(NAME);
    let copy = Command::new("/usr/bin/ditto")
        .arg(source)
        .arg(&next)
        .status()?;
    if !copy.success() {
        return Err(io::ErrorKind::Other.into());
    }
    if verified_revision(&next, requirement)? != revision {
        return Err(io::ErrorKind::InvalidData.into());
    }
    publish(&next, &app, previous)?;
    Ok(app)
}

fn verified_revision(app: &Path, requirement: &str) -> io::Result<String> {
    if app.is_symlink() {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    let valid = Command::new("/usr/bin/codesign")
        .args([
            "--verify",
            "--strict",
            "--all-architectures",
            "-R",
            requirement,
        ])
        .arg(app)
        .stderr(Stdio::null())
        .status()?;
    if !valid.success() {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    let path = app.join(REVISION);
    let metadata = fs::symlink_metadata(&path)?;
    if !metadata.is_file() || metadata.len() != 64 {
        return Err(io::ErrorKind::InvalidData.into());
    }
    let revision = fs::read_to_string(path)?;
    if revision.len() != 64 || !revision.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err(io::ErrorKind::InvalidData.into());
    }
    Ok(revision)
}

fn publish(next: &Path, app: &Path, previous: Option<DirectoryId>) -> io::Result<()> {
    // Exchange only after both signatures pass. An interrupted update leaves a runnable version.
    if previous != owned_directory(app)? {
        return Err(io::ErrorKind::AlreadyExists.into());
    }
    let flags = if previous.is_some() {
        libc::RENAME_SWAP
    } else {
        libc::RENAME_EXCL
    };
    let source = CString::new(next.as_os_str().as_bytes())?;
    let target = CString::new(app.as_os_str().as_bytes())?;
    // SAFETY: Both absolute paths are NUL-terminated and retained until the call returns.
    if unsafe { libc::renamex_np(source.as_ptr(), target.as_ptr(), flags) } != 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const FIXTURE_ID: &str = r#"=identifier "dev.codex.switch.desktop-video""#;

    fn sign_fixture(app: &Path, revision: &str) {
        let contents = app.join("Contents");
        fs::create_dir_all(contents.join("Resources")).unwrap();
        fs::create_dir_all(contents.join("MacOS")).unwrap();
        fs::write(
            contents.join("Info.plist"),
            include_bytes!("../../../desktop-video-macos/Info.plist"),
        )
        .unwrap();
        let executable = contents.join("MacOS/desktop-video-macos");
        if !executable.exists() {
            fs::copy("/bin/echo", executable).unwrap();
        }
        fs::write(app.join(REVISION), revision).unwrap();
        assert!(Command::new("/usr/bin/codesign")
            .args(["--force", "--sign", "-"])
            .arg(app)
            .status()
            .unwrap()
            .success());
    }

    #[test]
    fn reuse_is_based_on_signed_recorder_sources_and_never_trusts_a_changed_copy() {
        let directory = tempfile::tempdir().unwrap();
        let source = directory.path().join("source.app");
        let first = "a".repeat(64);
        sign_fixture(&source, &first);
        // The ad hoc fixture can exercise the native copy path but cannot satisfy a release pin.
        assert!(install(&source, directory.path(), &"b".repeat(40)).is_err());
        let deploy = || install_signed(&source, directory.path(), FIXTURE_ID);
        let app = deploy().unwrap();
        let initial = owned_directory(&app).unwrap().unwrap();
        let build = "Contents/Resources/host-build";
        fs::write(source.join(build), "changed").unwrap();
        sign_fixture(&source, &first);
        assert_eq!(owned_directory(&deploy().unwrap()).unwrap(), Some(initial));
        assert!(!app.join(build).exists());

        let second = "b".repeat(64);
        sign_fixture(&source, &second);
        assert_ne!(owned_directory(&deploy().unwrap()).unwrap(), Some(initial));
        assert_eq!(fs::read_to_string(app.join(REVISION)).unwrap(), second);
        assert!(app.join(build).is_file());

        fs::write(app.join(REVISION), &first).unwrap();
        assert!(deploy().is_err());
        assert_eq!(fs::read_to_string(app.join(REVISION)).unwrap(), first);
    }

    #[test]
    fn unsigned_or_redirected_copies_cannot_replace_the_recorder() {
        let directory = tempfile::tempdir().unwrap();
        let source = directory.path().join("source.app");
        fs::create_dir_all(source.join("Contents/Resources")).unwrap();
        fs::write(source.join(REVISION), "a".repeat(64)).unwrap();
        let pin = "b".repeat(40);
        assert!(install(&source, directory.path(), &pin).is_err());
        let dest = directory.path().join(NAME);
        assert!(!dest.exists());
        std::os::unix::fs::symlink(&source, &dest).unwrap();
        assert!(ensure_owned_directory(dest.clone()).is_err());
        assert!(install(&source, directory.path(), &pin).is_err());
        assert!(dest.is_symlink());
    }

    #[test]
    fn recorder_replacement_preserves_the_previous_version_in_staging() {
        let directory = tempfile::tempdir().unwrap();
        let next = directory.path().join("next");
        let app = directory.path().join(NAME);
        fs::create_dir(&next).unwrap();
        fs::write(next.join("version"), "first").unwrap();
        publish(&next, &app, None).unwrap();
        fs::create_dir(&next).unwrap();
        fs::write(next.join("version"), "second").unwrap();
        assert!(publish(&next, &app, None).is_err());
        let previous = owned_directory(&app).unwrap();
        publish(&next, &app, previous).unwrap();
        assert!(publish(&next, &app, previous).is_err());
        assert_eq!(fs::read_to_string(app.join("version")).unwrap(), "second");
        assert_eq!(fs::read_to_string(next.join("version")).unwrap(), "first");
    }
}
