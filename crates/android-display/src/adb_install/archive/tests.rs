use super::*;
use std::io::Write;
use zip::{write::SimpleFileOptions, ZipWriter};

#[test]
fn rejects_incorrect_size_digest_and_interrupted_input() {
    let package = Package {
        platform: "fixture",
        size: 3,
        sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
        files: &[],
    };
    assert_eq!(package.verify(&b"abc"[..]).unwrap(), b"abc");
    for input in ["", "ab", "abcd", "xyz"] {
        assert_eq!(package.verify(input.as_bytes()), Err(VerificationFailed));
    }
    let mut flood = io::repeat(0).take(10_000);
    assert_eq!(package.verify(&mut flood), Err(VerificationFailed));
    assert_eq!(flood.limit(), 9_996);
    struct Interrupted;
    impl Read for Interrupted {
        fn read(&mut self, _: &mut [u8]) -> io::Result<usize> {
            Err(io::ErrorKind::ConnectionReset.into())
        }
    }
    assert_eq!(package.verify(Interrupted), Err(DownloadFailed));
}

fn fixture(package: &Package, symlink: bool) -> Vec<u8> {
    let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
    let options = SimpleFileOptions::default();
    for name in package.files {
        let full = format!("platform-tools/{name}");
        if symlink && name.starts_with("adb") {
            writer.add_symlink(full, "../outside", options).unwrap();
        } else {
            writer.start_file(full, options).unwrap();
            writer.write_all(b"test").unwrap();
        }
    }
    for name in [
        "../outside",
        "platform-tools/../../outside",
        "platform-tools/fastboot",
    ] {
        writer.start_file(name, options).unwrap();
        writer.write_all(b"ignored").unwrap();
    }
    writer.finish().unwrap().into_inner()
}

#[test]
fn extracts_only_required_files_and_rejects_symbolic_links() {
    let Some(package) = package() else { return };
    let root = tempfile::tempdir().unwrap();
    let target = root.path().join("stage");
    package.extract(&fixture(package, false), &target).unwrap();
    for name in package.files {
        assert_eq!(fs::read(target.join(name)).unwrap(), b"test");
    }
    assert!(!target.join("fastboot").exists());
    assert!(!root.path().join("outside").exists());
    let link = root.path().join("link");
    assert_eq!(
        package.extract(&fixture(package, true), &link),
        Err(VerificationFailed)
    );
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(
            fs::metadata(target.join("adb"))
                .unwrap()
                .permissions()
                .mode()
                & 0o777,
            0o700
        );
    }
}
