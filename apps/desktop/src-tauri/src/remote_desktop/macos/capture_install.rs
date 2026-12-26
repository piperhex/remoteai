//! TCC groups apps nested in Contents/Helpers under the outer application.
//! Only an explicit local opt-in installs the signed recorder at a stable per-user path.
use std::{
    ffi::CString,
    fs::{self, DirBuilder},
    io,
    os::unix::{ffi::OsStrExt, fs::DirBuilderExt},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::Mutex,
};

const NAME: &str = "Remote AI Capture.app";
const REVISION: &str = "Contents/Resources/source.sha256";
const SIGNER: Option<&str> = option_env!("REMOTEAI_MACOS_CERT_SHA1");
static INSTALL: Mutex<()> = Mutex::new(());

pub(super) fn application() -> io::Result<PathBuf> {
    let _guard = INSTALL.lock().map_err(|_| io::ErrorKind::Other)?;
    let pin = SIGNER.ok_or(io::ErrorKind::PermissionDenied)?;
    let host = std::env::current_exe()?;
    let contents = host
        .parent()
        .and_then(Path::parent)
        .ok_or(io::ErrorKind::NotFound)?;
    let source = contents.join("Helpers").join(NAME);
    let directory = dirs::data_local_dir()
        .ok_or(io::ErrorKind::NotFound)?
        .join("dev.codex.switch/ScreenCapture");
    DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(&directory)?;
    install(&source, &directory, pin)
}

fn install(source: &Path, directory: &Path, pin: &str) -> io::Result<PathBuf> {
    let app = directory.join(NAME);
    let revision = source_revision(source)?;
    if app.try_exists()? {
        // Never replace an unrelated app, a symlink or a modified copy.
        verify(&app, pin)?;
        if source_revision(&app)? == revision {
            return Ok(app);
        }
    }
    verify(source, pin)?;
    let staging = tempfile::tempdir_in(directory)?;
    let next = staging.path().join(NAME);
    let copy = Command::new("/usr/bin/ditto")
        .arg(source)
        .arg(&next)
        .status()?;
    if !copy.success() {
        return Err(io::ErrorKind::Other.into());
    }
    verify(&next, pin)?;
    if source_revision(&next)? != revision {
        return Err(io::ErrorKind::InvalidData.into());
    }
    publish(&next, &app)?;
    Ok(app)
}

fn source_revision(app: &Path) -> io::Result<String> {
    let revision = fs::read_to_string(app.join(REVISION))?;
    if revision.len() != 64 || !revision.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err(io::ErrorKind::InvalidData.into());
    }
    Ok(revision)
}

fn verify(app: &Path, pin: &str) -> io::Result<()> {
    if app.is_symlink() || pin.len() != 40 || !pin.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    // The certificate hash in an Apple code requirement uses the native 40-hex syntax.
    let requirement =
        format!(r#"=identifier "dev.codex.switch.desktop-video" and certificate leaf = H"{pin}""#);
    let valid = Command::new("/usr/bin/codesign")
        .args([
            "--verify",
            "--strict",
            "--all-architectures",
            "-R",
            &requirement,
        ])
        .arg(app)
        .stderr(Stdio::null())
        .status()?;
    if !valid.success() {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    Ok(())
}

fn publish(next: &Path, app: &Path) -> io::Result<()> {
    // Exchange only after both signatures pass. An interrupted update leaves a runnable version.
    let flags = if app.try_exists()? {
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
        publish(&next, &app).unwrap();
        fs::create_dir(&next).unwrap();
        fs::write(next.join("version"), "second").unwrap();
        publish(&next, &app).unwrap();
        assert_eq!(fs::read_to_string(app.join("version")).unwrap(), "second");
        assert_eq!(fs::read_to_string(next.join("version")).unwrap(), "first");
    }
}
