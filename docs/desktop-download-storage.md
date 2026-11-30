# Desktop download storage

Desktop local and remote downloads use the Rust `download_files` service. The WebView forwards
transport messages and displays progress; it does not cache, decode, assemble or hash file content.
Ordinary browser clients retain the browser storage adapter because they cannot write native local files.

Files live below the application's local data directory, in `downloads/<sha256(task-id)>/`:

- `record.json` stores task metadata and durable byte ranges.
- `payload.part` is the file being received.
- `files/<original-name>` is the completed file, renamed from `payload.part` after verification.

For the Windows application this is `%LOCALAPPDATA%\dev.codex.switch\downloads\`.
Names and managed paths are validated in Rust. Open and Reveal accept only a task ID; neither operation
copies content, hashes it, nor attempts to regenerate a missing file. The same path survives restarts.
An explicit Save action lets the user export a copy to a chosen destination.

Legacy RPC chunks are decoded, checked for sequential offsets and expected lengths, and written by Rust.
Bulk transfers authenticate their manifest, decrypt ChaCha20-Poly1305 records, reject replay and invalid
fragments, verify each SHA-256 block and commit its bytes before acknowledging progress. Rust revalidates
partial blocks when resuming, and verifies the complete manifest file hash before publishing Ready.
Filesystem operations and verification run on blocking workers, never on the UI message thread.

At initialization, existing IndexedDB records are imported in bounded chunks. A record's old bytes are
removed only after native finalization succeeds. Failed imports retain their recoverable old cache and
appear as failed tasks; opening a file never starts migration. New native downloads do not open IndexedDB.
Native browser-engine downloads and conversation-sync tasks retain their existing transfer ownership.

Regression coverage includes Rust storage/receiver tests, desktop download tests, and
`apps/desktop/scripts/download-open-harness/verify.mjs`. The native fixture checks initial and repeated
Explorer handoff, process restart with identical file paths, encrypted bulk reception and cache migration.
