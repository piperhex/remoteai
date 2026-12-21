# Storage cleanup

Settings opens a separate cleanup page. Scanning does not delete anything. Users select categories,
review the confirmation, then see the number of files removed, bytes released, skips and failures.
Desktop local and remote workspaces clean **this computer**, not the connected remote workspace.
The authenticated hosted desktop UI cleans its serving computer. The independent Web app cleans only
its own browser cache; a browser cannot inspect a computer's application directories.

## Storage audit

A read-only inspection on 2026-12-01 checked the `dev.codex.switch` directories below Windows Roaming
and Local AppData against their readers and writers. Sizes are logical file sizes and change during use.

| Directory | Observed size | Decision |
| --- | ---: | --- |
| `codex-cli` | 12.30 GiB, 26 versions | Automatically remove unused older packages. Manual scans also exclude the latest previous package and files less than seven days old. |
| `.codex` | 9.85 GiB | Keep conversations, configuration, plugins and related resources. |
| `codex-gui-workspaces` | 10.42 GiB, with inaccessible entries | Keep user workspaces and files. |
| `proxy-history` | 7.07 GiB | Keep persisted request and conversation content, including attachment references. |
| `cli-gui` / `coze` | 1.46 / 0.98 GiB | Keep installed runtimes; ownership and active-version rules differ. |
| `update-peers` | 1.02 GiB | Keep active package-sharing snapshots and resumable updates; its service already owns eviction. |
| `browser-profile` / `EBWebView` | 0.78 / 0.83 GiB | Keep browser profiles, sessions, cookies, downloads and offline site data. |
| `computer-use` | 0.44 GiB | Keep the installed computer-control runtime. |
| `logs` | 10.70 MiB | Only the known rotated diagnostic log is eligible after seven days. |
| root `*.tmp-*` | Small save remnants | Only recognized settings/language/auth save remnants older than seven days, with no live creating process. |
| `browser-home` / `conversation-sync` | Empty on the inspected computer | Keep sync state. Web home packages can be downloaded again and have their own browser-only category. |

Accounts, databases, configuration and recovery backups, screenshots, attachments and download records
are not garbage. Development test directories elsewhere in AppData are outside the product cleanup
allowlist. No live user data was deleted during this audit or feature validation.

The final read-only scan using the implemented policy found **11,948,958,903 bytes (11.13 GiB)**:
1,049 old-version files (11,948,862,908 bytes) and 62 expired temporary files (95,995 bytes).
No rotated logs were old enough. The running protected sandbox service belonged to a separate Codex
installation; none of these old versions contained that service executable. Current, pending, running
and most recent previous versions remained outside the candidate set.

## Automatic Codex CLI cleanup

Desktop and headless services check for unused older Codex CLI packages once per application start,
after the initial update check, even when that check fails. Later update checks do not run cleanup.
Normally only the active package remains. Pending updates and packages in use are protected.
If activity, installation or a valid manual scan blocks cleanup, the next attempt is at the next start.
Temporary files, logs and browser caches remain manual.

## Safety and implementation

- `storage_cleanup` performs all filesystem and process inspection in blocking workers behind async Tauri commands.
- A per-application state owns one scan, valid for 15 minutes. Requests contain a scan ID and typed category IDs,
  never paths. Consuming the scan prevents replay after a lost cleanup response.
- Cleanup rebuilds eligibility under the CLI download/publication/metadata guards. It checks current process
  executable paths, installation records, file ages, modification times and sizes again before deletion.
- Both paths require a complete current package and readable, link-free candidate trees with a valid
  executable. Only the manual scan applies a seven-day grace period and reserves the previous version.
  Invalid installation records prevent version cleanup. On Windows, an inaccessible process protects every
  version containing its executable name. Unrelated protected services do not block other versions. On Unix,
  where process names can be changed or truncated, unknown Codex process locations prevent version cleanup.
- Cleanup removes the executable last so a failed resource deletion can be retried on a later scan.
  Files are removed individually and directories only when empty. Every operation checks the app root
  and intervening components for symlinks and Windows reparse points. No recursive deletion API is used.
- Web uses an explicit CacheStorage name, snapshots individual responses, and checks their hashes again.
  It does not clear localStorage, IndexedDB, sign-in credentials or arbitrary site caches.
- Returned sizes measure file/response bytes, not filesystem allocation or browser quota. Changed, locked or
  unreadable files are retained and reported. Newly created files are outside the confirmed scan.

## Verification

Run Rust tests filtered by `storage_cleanup` and the CLI release tests. Run the desktop production build,
Web checks/build, shared boundary and i18n checks. The browser suite is
`node scripts/test-playwright.mjs --config apps/desktop/scripts/playwright.storage-cleanup.config.ts`
from the repository root (or use the equivalent paths from `apps/desktop`). It exercises the application
components with isolated desktop IPC fixtures and the running Web app's real CacheStorage. Evidence is
written to `.codex-tmp/cleanup-*.png`; desktop fixtures do not delete the machine's application data.

On Windows, run
`cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml startup_activates_the_cached_package -- --ignored`
separately to verify startup cleanup and subsequent updates in an isolated Tauri application.

Validated on Windows: 8 cleanup safety tests, 37 CLI release regression tests, the explicit read-only
audit, and 9 browser tests passed. Two CLI integration tests requiring external download fixtures remain
opt-in. Desktop/Web production builds, Native type checks, i18n generation/ownership, boundary checks,
Rust formatting and all-target Clippy passed. The screenshot evidence includes settings entry, scanning,
confirmation, cleanup result and failure states at default and enlarged font preferences.
