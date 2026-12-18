use super::{
    disk,
    manifest::ManifestBuilder,
    model::{DownloadError, Manifest, ManifestPage, Task, BLOCK_BYTES},
    receiver::{Receiver, ReceiverKey},
    storage::DownloadFileState,
};
use chacha20poly1305::{
    aead::{Aead, Payload},
    ChaCha20Poly1305, KeyInit, Nonce,
};
use sha2::{Digest, Sha256};
use uuid::Uuid;

fn task(size: u64) -> Task {
    serde_json::from_value(serde_json::json!({"id": Uuid::new_v4().to_string(), "name": "report.bin",
        "size": size, "received": 0, "status": "downloading", "source": {}, "createdAt": 1, "message": ""})).unwrap()
}
fn manifest(bytes: &[u8]) -> ManifestBuilder {
    let hashes: Vec<_> = bytes
        .chunks(BLOCK_BYTES as usize)
        .map(|b| hex::encode(Sha256::digest(b)))
        .collect();
    let file_hash = hex::encode(Sha256::digest(bytes));
    let mut hash = Sha256::new();
    hash.update(b"remote-ai:file-manifest:v1:sha256\0");
    hash.update((bytes.len() as u64).to_be_bytes());
    hash.update((BLOCK_BYTES as u32).to_be_bytes());
    hash.update((hashes.len() as u32).to_be_bytes());
    for block in &hashes {
        hash.update(hex::decode(block).unwrap());
    }
    hash.update(hex::decode(&file_hash).unwrap());
    let manifest_id = hex::encode(hash.finalize());
    let value = Manifest {
        version: 1,
        algorithm: "sha256".into(),
        manifest_id: manifest_id.clone(),
        size: bytes.len() as u64,
        block_size: BLOCK_BYTES,
        block_count: hashes.len(),
        file_hash,
        source_version: "r1".into(),
    };
    let mut builder = ManifestBuilder::new(value).unwrap();
    if !hashes.is_empty() {
        builder
            .page(ManifestPage {
                manifest_id,
                page: 0,
                total_pages: 1,
                hashes,
            })
            .unwrap();
    }
    builder
}
#[test]
fn map_exports_read_only_the_owners_finished_archive_in_bounded_chunks() {
    use base64::{engine::general_purpose::STANDARD, Engine};
    let root = tempfile::tempdir().unwrap();
    for extension in ["rmind", "xmind"] {
        let mut task = task(BLOCK_BYTES + 3);
        task.name = format!("plan.{extension}");
        task.extra.insert(
            "source".into(),
            serde_json::json!({"deviceId": "mind-map", "owner": "alice"}),
        );
        let path = disk::directory(root.path(), &task.id).unwrap();
        let mut record = disk::reset(&path, task, false).unwrap();
        let bytes = vec![7; BLOCK_BYTES as usize];
        disk::write(&path, &mut record, 0, &bytes).unwrap();
        disk::write(&path, &mut record, BLOCK_BYTES, b"end").unwrap();
        let read = |r: &super::model::Record, owner, offset| {
            disk::read_map_export(&path, r, owner, offset)
        };
        assert!(read(&record, "alice", 0).is_err());
        record.task.status = "completed".into();
        disk::finish(&path, &mut record).unwrap();
        disk::persist(&path, &record).unwrap();
        let mut restored = disk::load(&path).unwrap();
        assert_eq!(read(&restored, "alice", 0).unwrap(), STANDARD.encode(bytes));
        assert_eq!(
            read(&restored, "alice", BLOCK_BYTES).unwrap(),
            STANDARD.encode(b"end")
        );
        assert!(read(&restored, "alice", BLOCK_BYTES + 3).is_err());
        assert!(read(&restored, "bob", 0).is_err());
        restored.task.extra.get_mut("source").unwrap()["deviceId"] = "other".into();
        assert!(read(&restored, "alice", 0).is_err());
    }
}

#[test]
fn cold_listing_rejects_records_filed_under_a_different_task_id() {
    let root = tempfile::tempdir().unwrap();
    let wrong = disk::directory(root.path(), "other").unwrap();
    disk::reset(&wrong, task(4), false).unwrap();
    let state = DownloadFileState::default();
    assert!(matches!(
        state.list(root.path()),
        Err(DownloadError::Invalid)
    ));
    assert!(matches!(
        state.get(root.path(), "other"),
        Err(DownloadError::Invalid)
    ));
}

#[cfg(windows)]
#[test]
fn snapshots_read_live_progress_without_reopening_the_checkpoint() {
    use std::os::windows::fs::OpenOptionsExt;
    let root = tempfile::tempdir().unwrap();
    let state = DownloadFileState::default();
    let item = task(6);
    let entry = state.get(root.path(), &item.id).unwrap();
    let path = {
        let mut download = entry.lock().unwrap();
        download.reset(item, false).unwrap();
        download.write(0, b"abc").unwrap();
        download.directory.join("record.json")
    };
    let exclusive = std::fs::File::options()
        .read(true)
        .share_mode(0)
        .open(path)
        .unwrap();
    assert_eq!(state.list(root.path()).unwrap()[0].received, 3);
    drop(exclusive);
    entry.lock().unwrap().write(3, b"def").unwrap();
    assert_eq!(state.list(root.path()).unwrap()[0].received, 6);
    assert_eq!(
        DownloadFileState::default().list(root.path()).unwrap()[0].received,
        6
    );
}

#[cfg(windows)]
#[test]
fn checkpoint_replacement_recovers_when_a_windows_reader_closes() {
    let root = tempfile::tempdir().unwrap();
    let item = task(6);
    let path = disk::directory(root.path(), &item.id).unwrap();
    let mut record = disk::reset(&path, item, false).unwrap();
    let reader = std::fs::File::open(path.join("record.json")).unwrap();
    let release = std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(30));
        drop(reader);
    });
    let result = disk::write(&path, &mut record, 0, b"abc");
    release.join().unwrap();
    result.unwrap();
    assert_eq!(disk::load(&path).unwrap().task.received, 3);
    assert_eq!(disk::read_range(&path, 0, 3).unwrap(), b"abc");
}

#[cfg(windows)]
#[test]
fn persistent_windows_lock_keeps_the_last_durable_offset_resumable() {
    use std::os::windows::fs::OpenOptionsExt;
    let root = tempfile::tempdir().unwrap();
    let item = task(6);
    let path = disk::directory(root.path(), &item.id).unwrap();
    let mut record = disk::reset(&path, item, false).unwrap();
    disk::write(&path, &mut record, 0, b"abc").unwrap();
    let lock = std::fs::File::options()
        .read(true)
        .share_mode(0)
        .open(path.join("record.json"))
        .unwrap();
    assert!(matches!(
        disk::write(&path, &mut record, 3, b"def"),
        Err(DownloadError::Storage)
    ));
    drop(lock);
    assert_eq!(record.task.received, 3);
    let mut resumed = disk::load(&path).unwrap();
    assert_eq!(resumed.task.received, 3);
    disk::write(&path, &mut resumed, 3, b"def").unwrap();
    assert_eq!(resumed.ranges, vec![(0, 6)]);
    assert_eq!(disk::read_range(&path, 0, 6).unwrap(), b"abcdef");
}

#[test]
fn completed_file_survives_restart_and_open_never_rehashes_or_copies() {
    let root = tempfile::tempdir().unwrap();
    let state = DownloadFileState::default();
    let mut task = task(4);
    let entry = state.get(root.path(), &task.id).unwrap();
    let mut download = entry.lock().unwrap();
    download.reset(task.clone(), false).unwrap();
    download.write(0, b"test").unwrap();
    task.manifest = Some(manifest(b"test").manifest);
    task.status = "ready".into();
    download.put(task.clone()).unwrap();
    let path = disk::ready_path(&download.directory, download.record.as_ref().unwrap()).unwrap();
    assert!(!download.directory.join("payload.part").exists());
    drop(download);
    drop(entry);
    drop(state);
    let restarted = DownloadFileState::default();
    assert_eq!(restarted.list(root.path()).unwrap()[0].status, "ready");
    // Opening a user-edited file is permitted; neither opening nor listing hashes its contents again.
    std::fs::write(&path, b"edit").unwrap();
    let entry = restarted.get(root.path(), &task.id).unwrap();
    let download = entry.lock().unwrap();
    assert_eq!(
        disk::ready_path(&download.directory, download.record.as_ref().unwrap()).unwrap(),
        path
    );
    assert_eq!(
        std::fs::read_dir(path.parent().unwrap()).unwrap().count(),
        1
    );
}
#[test]
fn same_name_markdown_exports_survive_restart_and_delete_independently() {
    let root = tempfile::tempdir().unwrap();
    let state = DownloadFileState::default();
    let original = "## 清晨\r\n\r\n带上相机 📷  \r\n".as_bytes();
    let mut ids = Vec::new();
    for bytes in [original, &[]] {
        let mut item = task(bytes.len() as u64);
        item.name = "周末出行计划.md".into();
        item.status = "preparing".into();
        item.extra.insert(
            "source".into(),
            serde_json::json!({"owner": "desktop-local", "deviceId": "notes"}),
        );
        ids.push(item.id.clone());
        let entry = state.get(root.path(), &item.id).unwrap();
        let mut download = entry.lock().unwrap();
        download.reset(item.clone(), false).unwrap();
        if !bytes.is_empty() {
            download.write(0, bytes).unwrap();
        }
        item.received = item.size;
        item.status = "completed".into();
        download.put(item).unwrap();
    }
    drop(state);
    let restarted = DownloadFileState::default();
    let files = restarted.list(root.path()).unwrap();
    assert_eq!(files.len(), 2);
    for (id, bytes) in ids.iter().rev().zip([&[][..], original]) {
        let entry = restarted.get(root.path(), id).unwrap();
        let download = entry.lock().unwrap();
        let record = download.record.as_ref().unwrap();
        assert_eq!(record.task.status, "completed");
        assert_eq!(record.task.extra["source"]["deviceId"], "notes");
        let path = disk::ready_path(&download.directory, record).unwrap();
        assert_eq!(std::fs::read(path).unwrap(), bytes);
        drop(download);
        restarted.remove(root.path(), id).unwrap();
    }
    assert!(restarted.list(root.path()).unwrap().is_empty());
}

#[test]
fn holes_and_wrong_hash_cannot_become_ready() {
    let root = tempfile::tempdir().unwrap();
    let mut task = task(6);
    let path = disk::directory(root.path(), &task.id).unwrap();
    let mut record = disk::reset(&path, task.clone(), false).unwrap();
    disk::write(&path, &mut record, 3, b"def").unwrap();
    assert!(matches!(
        disk::finish(&path, &mut record),
        Err(DownloadError::Integrity)
    ));
    disk::write(&path, &mut record, 0, b"abc").unwrap();
    task.manifest = Some(manifest(b"abcdef").manifest);
    record.task = task;
    std::fs::write(path.join("payload.part"), b"broken").unwrap();
    assert!(matches!(
        disk::finish(&path, &mut record),
        Err(DownloadError::Integrity)
    ));
    assert!(!record.complete);
    std::fs::write(path.join("payload.part"), b"abcdef").unwrap();
    disk::finish(&path, &mut record).unwrap();
}
#[test]
fn interrupted_rename_recovers_without_copying() {
    let root = tempfile::tempdir().unwrap();
    let task = task(4);
    let path = disk::directory(root.path(), &task.id).unwrap();
    let mut record = disk::reset(&path, task, false).unwrap();
    disk::write(&path, &mut record, 0, b"test").unwrap();
    std::fs::create_dir(path.join("files")).unwrap();
    std::fs::rename(path.join("payload.part"), path.join("files/report.bin")).unwrap();
    disk::finish(&path, &mut record).unwrap();
    assert!(record.complete);
}
#[test]
fn manifest_identity_is_authenticated() {
    let mut builder = manifest(b"test");
    builder.authenticate().unwrap();
    builder.hashes[0][0] ^= 1;
    assert!(matches!(
        builder.authenticate(),
        Err(DownloadError::Manifest)
    ));
}
fn frame(
    id: &str,
    epoch: &str,
    request: &str,
    offset: u32,
    sequence: u32,
    bytes: &[u8],
) -> Vec<u8> {
    let mut header = vec![0x52, 0x41, 0x42, 0x31, 1, 1, 0, 72];
    for value in [id, epoch, request] {
        header.extend(Uuid::parse_str(value).unwrap().as_bytes());
    }
    for value in [0, offset, bytes.len() as u32, sequence] {
        header.extend(value.to_be_bytes());
    }
    let mut nonce = [0; 12];
    nonce[8..].copy_from_slice(&sequence.to_be_bytes());
    let cipher = ChaCha20Poly1305::new_from_slice(&[7; 32]).unwrap();
    let encrypted = cipher
        .encrypt(
            Nonce::from_slice(&nonce),
            Payload {
                msg: bytes,
                aad: &header,
            },
        )
        .unwrap();
    header.extend(encrypted);
    header
}
#[test]
fn rust_decrypts_assembles_verifies_and_durably_acknowledges() {
    let root = tempfile::tempdir().unwrap();
    let task = task(4);
    let path = disk::directory(root.path(), &task.id).unwrap();
    let mut record = disk::reset(&path, task.clone(), false).unwrap();
    let epoch = Uuid::new_v4().to_string();
    let mut receiver = Receiver::new(
        manifest(b"test"),
        ReceiverKey {
            key: vec![7; 32],
            transfer_id: task.id.clone(),
            epoch: epoch.clone(),
        },
    )
    .unwrap();
    let request = serde_json::to_value(receiver.next().unwrap().unwrap()).unwrap();
    let request_id = request["requestId"].as_str().unwrap();
    let first = frame(&task.id, &epoch, request_id, 0, 1, b"te");
    assert!(
        !receiver
            .accept(&path, &mut record, &first)
            .unwrap()
            .complete
    );
    assert_eq!(disk::load(&path).unwrap().task.received, 0);
    let second = frame(&task.id, &epoch, request_id, 2, 2, b"st");
    assert!(
        receiver
            .accept(&path, &mut record, &second)
            .unwrap()
            .complete
    );
    assert_eq!(disk::load(&path).unwrap().task.received, 4);
    assert!(receiver.next().unwrap().is_none());
}
#[test]
fn restart_rejects_corrupt_partial_blocks() {
    let root = tempfile::tempdir().unwrap();
    let task = task(4);
    let path = disk::directory(root.path(), &task.id).unwrap();
    let mut record = disk::reset(&path, task.clone(), false).unwrap();
    disk::write(&path, &mut record, 0, b"oops").unwrap();
    let mut receiver = Receiver::new(
        manifest(b"test"),
        ReceiverKey {
            key: vec![7; 32],
            transfer_id: task.id,
            epoch: Uuid::new_v4().to_string(),
        },
    )
    .unwrap();
    receiver.restore(&path, &mut record).unwrap();
    assert_eq!(record.task.received, 0);
    assert!(receiver.next().unwrap().is_some());
}

#[test]
fn malformed_or_replayed_ciphertext_never_advances_the_checkpoint() {
    for failure in ["tag", "offset", "replay"] {
        let root = tempfile::tempdir().unwrap();
        let task = task(4);
        let path = disk::directory(root.path(), &task.id).unwrap();
        let mut record = disk::reset(&path, task.clone(), false).unwrap();
        let epoch = Uuid::new_v4().to_string();
        let mut receiver = Receiver::new(
            manifest(b"test"),
            ReceiverKey {
                key: vec![7; 32],
                transfer_id: task.id.clone(),
                epoch: epoch.clone(),
            },
        )
        .unwrap();
        let request = serde_json::to_value(receiver.next().unwrap().unwrap()).unwrap();
        let request_id = request["requestId"].as_str().unwrap();
        let first = frame(&task.id, &epoch, request_id, 0, 1, b"te");
        receiver.accept(&path, &mut record, &first).unwrap();
        let offset = if failure == "offset" { 1 } else { 2 };
        let sequence = if failure == "replay" { 1 } else { 2 };
        let mut invalid = frame(&task.id, &epoch, request_id, offset, sequence, b"st");
        if failure == "tag" {
            *invalid.last_mut().unwrap() ^= 1;
        }
        assert!(receiver.accept(&path, &mut record, &invalid).is_err());
        assert_eq!(disk::load(&path).unwrap().task.received, 0);
        assert!(!record.complete);
    }
}
#[test]
fn untrusted_names_and_oversized_writes_are_rejected() {
    for name in ["../escape", "NUL.txt", "trailing.", "a:b", ""] {
        let mut task = task(4);
        task.name = name.into();
        assert!(task.validate().is_err());
    }
    let root = tempfile::tempdir().unwrap();
    let task = task(4);
    let path = disk::directory(root.path(), &task.id).unwrap();
    let mut record = disk::reset(&path, task, false).unwrap();
    assert!(disk::write(&path, &mut record, 3, b"too long").is_err());
    assert_eq!(disk::load(&path).unwrap().task.received, 0);
}
