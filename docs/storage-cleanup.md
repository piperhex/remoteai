# Storage cleanup

Settings opens a separate cleanup page. Scanning does not delete anything. Users select categories,
review the confirmation, then see the number of files removed, bytes released, skips and failures.
Desktop local and remote workspaces clean **this computer**, not the connected remote workspace.
The authenticated hosted desktop UI cleans its serving computer. The independent Web app cleans only
its own browser cache; a browser cannot inspect a computer's application directories.

## Proxy session history

Settings → Storage → Cleanup has a separate action for proxy history. Log diagnostics → Proxy sessions
opens the same section. Selecting all ordinary file categories never selects proxy history.

The proxy saves request and response text by default in `proxy-history/history.sqlite3` under the
serving application's data directory. On Windows the usual location is
`%APPDATA%\dev.codex.switch\proxy-history`. Image files live in its `attachments` directory.
The latest 500 requests per session are retained. Existing capture limits for oversized events and
attachments still apply. Previously truncated content cannot be recovered.

In the proxy request inspector, Payload and Response open valid JSON with syntax highlighting and
foldable objects and arrays. Switch to Plain text to see the saved representation, including its
original whitespace. This is the captured content, with images handled separately. The proxy also
keeps UTF-8 text explicitly served as `text/plain`. Partial or non-JSON content opens as text.
Search works in both modes and Preview. Press Ctrl+F or Command+F to focus the search field,
Enter for the next match, and Shift+Enter for the previous one. Search reveals folded matches.

The Headers tab shows the client request and response and each upstream exchange, including retries
and redirects. It displays credentials and cookies in full. Check for secrets before sharing a
screenshot or copying any fields. Older records can only show the fields originally saved.
The proxy encrypts full header snapshots in the history database with a key held in the system
credential store. If the store is unavailable, new snapshots stay in memory only and may be lost
when the application exits. Exported diagnostic logs do not include these snapshots.

| Confirmation | Effect on eligible proxy sessions |
| --- | --- |
| Clear and hide (default) | Clear request and response bodies and full header snapshots, mark the requests as deleted and hide them from diagnostics. Keep session metadata, status codes, timings, usage, cost estimates and attachment references. A new request makes the session visible again with only its new requests. |
| Delete permanently | Delete the matching sessions, including earlier hidden requests, proxy statistics and attachment references. Remove images only when no other request references them. An active writer delays removal until its writes finish. |

Both actions are irreversible. They leave the original conversations and the separate global token
usage database intact. The size shown is the database plus its write-ahead log. The result reports
the measured decrease in that size after compaction. Active sessions, retained metadata, concurrent
writes and free disk space can affect the amount reclaimed.

The read-only scan collects session identifiers and counters without opening a proxy writer. The
server keeps a single-use scan for 15 minutes and rechecks each target before committing its transaction.
Active sessions, sessions that received a request after the scan, and newly created sessions are protected.
The active inspector subscribes to `proxySessions` and to `proxyRequests` for the selected live session.
The host pushes summaries. Idle histories can reuse the last result for the same revision.
`list_proxy_session_requests` still accepts older calls with only a session ID. Explicit reads use
`view: "summary"` for the list and `view: { request: id }` for the selected body. The inspector reads full
headers separately with `get_proxy_session_headers` for the selected request. All reads omit deleted requests.

## Storage audit

A read-only inspection on 2026-12-01 checked the `dev.codex.switch` directories below Windows Roaming
and Local AppData against their readers and writers. Sizes are logical file sizes and change during use.

| Directory | Observed size | Decision |
| --- | ---: | --- |
| `codex-cli` | 12.30 GiB, 26 versions | Clean eligible old versions; retain current, pending, running and most recent previous versions. |
| `.codex` | 9.85 GiB | Keep conversations, configuration, plugins and related resources. |
| `codex-gui-workspaces` | 10.42 GiB, with inaccessible entries | Keep user workspaces and files. |
| `proxy-history` | 7.07 GiB | Exclude from file cleanup. Offer separate, confirmed proxy history cleanup. |
| `cli-gui` / `coze` | 1.46 / 0.98 GiB | Keep installed runtimes; ownership and active-version rules differ. |
| `update-peers` | 1.02 GiB | Keep active package-sharing snapshots and resumable updates; its service already owns eviction. |
| `browser-profile` / `EBWebView` | 0.78 / 0.83 GiB | Keep browser profiles, sessions, cookies, downloads and offline site data. |
| `computer-use` | 0.44 GiB | Keep the installed computer-control runtime. |
| `logs` | 10.70 MiB | Only the known rotated diagnostic log is eligible after seven days. |
| root `*.tmp-*` | Small save remnants | Only recognized settings/language/auth save remnants older than seven days, with no live creating process. |
| `browser-home` / `conversation-sync` | Empty on the inspected computer | Keep sync state. Web home packages can be downloaded again and have their own browser-only category. |

The file scanner excludes accounts, databases, configuration and recovery backups, screenshots,
attachments and download records. Development test directories elsewhere in AppData are outside the product cleanup
allowlist. No live user data was deleted during this audit or feature validation.

The final read-only scan using the implemented policy found **11,948,958,903 bytes (11.13 GiB)**:
1,049 old-version files (11,948,862,908 bytes) and 62 expired temporary files (95,995 bytes).
No rotated logs were old enough. The running protected sandbox service belonged to a separate Codex
installation; none of these old versions contained that service executable. Current, pending, running
and most recent previous versions remained outside the candidate set.

## Safety and implementation

- `storage_cleanup` performs all filesystem and process inspection in blocking workers behind async Tauri commands.
- A per-application state owns one scan, valid for 15 minutes. Requests contain a scan ID and typed category IDs,
  never paths. Consuming the scan prevents replay after a lost cleanup response.
- Cleanup rebuilds eligibility under the CLI download/publication/metadata guards. It checks current process
  executable paths, installation records, file ages, modification times and sizes again before deletion.
- A version is eligible only when its entire tree is readable, older than seven days, and contains no links.
  Invalid installation records prevent version cleanup. On Windows, an inaccessible process protects every
  version containing its executable name. Unrelated protected services do not block other versions. On Unix,
  where process names can be changed or truncated, unknown Codex process locations prevent version cleanup.
- Files are removed individually; directories are removed only when empty. Every operation checks the app root
  and intervening components for symlinks and Windows reparse points. No recursive deletion API is used.
- Web uses an explicit CacheStorage name, snapshots individual responses, and checks their hashes again.
  It does not clear localStorage, IndexedDB, sign-in credentials or arbitrary site caches.
- Returned sizes measure file/response bytes, not filesystem allocation or browser quota. Changed, locked or
  unreadable files are retained and reported. Newly created files are outside the confirmed scan.

## Verification

Run Rust tests filtered by `storage_cleanup`, `local_proxy` and the CLI release tests. Run the desktop production build,
Web checks/build, shared boundary and i18n checks. The browser suite is
`node scripts/test-playwright.mjs --config apps/desktop/scripts/playwright.storage-cleanup.config.ts`
from the repository root (or use the equivalent paths from `apps/desktop`). It exercises the application
components with isolated desktop IPC fixtures and the running Web app's real CacheStorage. Evidence is
written to `.codex-tmp/cleanup-*.png`; desktop fixtures do not delete the machine's application data.

Validated on Windows: 8 cleanup safety tests, 37 CLI release regression tests, the explicit read-only
audit, and 9 browser tests passed. Two CLI integration tests requiring external download fixtures remain
opt-in. Desktop/Web production builds, Native type checks, i18n generation/ownership, boundary checks,
Rust formatting and all-target Clippy passed. The screenshot evidence includes settings entry, scanning,
confirmation, cleanup result and failure states at default and enlarged font preferences.
