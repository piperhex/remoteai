use super::*;
use std::io::{Cursor, Write};

#[test]
fn upload_metadata_is_bounded_and_cannot_contain_host_paths() {
    let value = br#"{"homeId":"home-id","sessionIds":["a"]}"#;
    let mut bytes = (value.len() as u32).to_be_bytes().to_vec();
    bytes.extend_from_slice(value);
    let parsed = read_metadata::<ThreadOptions>(&mut Cursor::new(bytes)).unwrap();
    assert_eq!(parsed.home_id.as_deref(), Some("home-id"));
    assert_eq!(parsed.session_ids, ["a"]);
    let malicious = br#"{"importPath":"C:/secret"}"#;
    let mut bytes = (malicious.len() as u32).to_be_bytes().to_vec();
    bytes.extend_from_slice(malicious);
    assert!(read_metadata::<ThreadOptions>(&mut Cursor::new(bytes)).is_err());
    assert!(read_metadata::<ThreadOptions>(&mut Cursor::new(
        (METADATA_LIMIT as u32 + 1).to_be_bytes()
    ))
    .is_err());
    assert!(read_metadata::<ThreadOptions>(&mut Cursor::new([0, 0, 0, 4, b'{'])).is_err());
}

#[test]
fn thread_package_validation_rejects_compressed_manifest_bombs() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("test.zip");
    for size in [16, ZIP_MANIFEST_LIMIT + 1] {
        let mut archive = zip::ZipWriter::new(File::create(&path).unwrap());
        let options = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Deflated);
        archive.start_file("manifest.json", options).unwrap();
        archive.write_all(&vec![b' '; size as usize]).unwrap();
        archive.finish().unwrap();
        assert_eq!(
            validate_thread_zip(&path).is_ok(),
            size <= ZIP_MANIFEST_LIMIT
        );
    }
}
