use super::*;

#[test]
fn rejects_paths_reserved_names_and_excessive_sizes() {
    let mut files = DownloadFiles::default();
    for name in [
        "", ".", "..", "../x", "C:\\x", "a/b", "a:b", "CON", "nul.txt", "LPT1.log", "a.", "a ",
    ] {
        assert!(files.begin(name, 0).is_err(), "{name}");
    }
    assert!(files.begin("test.txt", MAX_FILE_BYTES + 1).is_err());
    assert!(files.begin("报告.md", 0).is_ok());
}

#[test]
fn publishes_exact_bytes_only_when_complete_and_cleans_up_on_drop() {
    let mut files = DownloadFiles::default();
    let id = files.begin("report.txt", 5).unwrap();
    files.write(&id, b"hello").unwrap();
    let download = Arc::new(files.take(&id).unwrap().finish().unwrap());
    let path = download.path.clone();
    assert_eq!(std::fs::read(&path).unwrap(), b"hello");
    files.retain(id.clone(), download);
    assert!(path.exists());
    assert!(files.opened(&id).unwrap().is_valid());
    drop(files);
    assert!(!path.exists());
}

#[test]
fn rejects_incomplete_oversized_and_unknown_writes_and_cancels_temporary_files() {
    let mut files = DownloadFiles::default();
    let id = files.begin("a.txt", 3).unwrap();
    let directory = files.pending[&id].directory.path().to_owned();
    assert!(files.write(&id, b"long").is_err());
    assert!(files.write(&id, &vec![0; MAX_CHUNK_BYTES + 1]).is_err());
    assert!(files.write("missing", b"a").is_err());
    assert!(files.write(&id, b"").is_err());
    files.write(&id, b"a").unwrap();
    assert!(files.take(&id).unwrap().finish().is_err());
    assert!(!directory.exists());
    let id = files.begin("empty.txt", 0).unwrap();
    assert!(files.take(&id).unwrap().finish().is_ok());
    let id = files.begin("cancelled.txt", 1).unwrap();
    let directory = files.pending[&id].directory.path().to_owned();
    files.cancel(&id);
    assert!(!directory.exists());
}

#[test]
fn invalidates_deleted_truncated_and_same_length_modified_cached_files() {
    let mut files = DownloadFiles::default();
    let id = files.begin("report.txt", 5).unwrap();
    files.write(&id, b"hello").unwrap();
    let download = Arc::new(files.take(&id).unwrap().finish().unwrap());
    files.retain(id.clone(), Arc::clone(&download));
    assert!(files.opened(&id).unwrap().is_valid());
    for bytes in [b"wrong".as_slice(), b"hi"] {
        std::fs::write(&download.path, bytes).unwrap();
        File::options()
            .write(true)
            .open(&download.path)
            .unwrap()
            .set_times(
                std::fs::FileTimes::new()
                    .set_modified(download.modified - std::time::Duration::from_secs(1)),
            )
            .unwrap();
        assert!(!files.opened(&id).unwrap().is_valid());
    }
    std::fs::remove_file(&download.path).unwrap();
    assert!(!files.opened(&id).unwrap().is_valid());
    assert!(files.opened("unknown").is_none());
}

#[test]
fn supports_bounded_binary_chunks_without_changing_bytes() {
    let bytes = vec![7; MAX_CHUNK_BYTES];
    let mut files = DownloadFiles::default();
    let id = files.begin("large.bin", bytes.len() as u64).unwrap();
    files.write(&id, &bytes).unwrap();
    let download = files.take(&id).unwrap().finish().unwrap();
    assert!(download.is_valid());
    assert_eq!(std::fs::read(&download.path).unwrap(), bytes);
}
