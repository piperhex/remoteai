# Notes and offline replicas

Open **Discover → Notes**. Desktop users can also pin Notes to the sidebar. Enter a title separately
from the Markdown. The title is visible in the account directory, so avoid including sensitive text
in it. An empty title receives a localized placeholder. Search covers titles and locally available text.

## Where data lives

| Location | Stored data |
| --- | --- |
| Account directory | Account and note IDs, title, revision, opaque version key, modification time and deletion marker |
| Desktop or browser | Account-scoped replicas, drafts and pending updates in IndexedDB `remoteai-notes` |
| Native | The same records in the app's SQLite key-value store |
| Relay | Encrypted packets in transit, with no persistent body storage |

A signed-out desktop has a separate local library. A signed-in device can read a saved copy without
the directory service. A Web client still needs the application and editor assets available to load.
The Vditor runtime is bundled with its locales, syntax highlighting, diagrams and math fonts. The
sandbox disallows external image, script and network requests. Copy Markdown to take a separate backup.

Opening an uncached note requires another running client on the account with that revision. Its
Notes page can be closed. Fetching starts on the existing encrypted Relay channel and can switch to
a direct WebRTC connection. The receiver checks the transfer size and the salted version key before
replacing the local copy. The transfer limit is 16 MiB of UTF-8 Markdown. Oversized drafts stay local.
Clearing site storage, removing an app or losing a device with the sole copy can permanently lose text.

## Revision handling

- Local changes are persisted before a directory update. The server accepts only metadata on
  `GET /api/v1/notes` and `PUT /api/v1/notes/:id`. It never receives Markdown via those endpoints.
- A successful edit advances that note's revision. A lost acknowledgement can be retried. Device
  timestamps are for display and ordering only. Directory refreshes and writes are single-flight.
- When another device has a newer version, the editor identifies the older local copy. Fetch the
  newer version, or edit to keep a separate note. Conflicting drafts also survive remote deletion.
  A stale delete is canceled. Local browser writes check for concurrent changes from other tabs.
- A confirmed deletion clears the local copy when each device next synchronizes. A deletion marker
  prevents an older device from silently recreating the original ID.

## Rollout and verification

Apply [the directory migration](../apps/admin/sql/20261215-note-directory.sql), update the protected
Kong route and release the Go service with the account-scoped `note-connect` handler before enabling
cross-device use. See [the server contract](../apps/admin/docs/notes.md). On an older server the client
retains pending edits locally until synchronization succeeds.

Install the Desktop, Web and Native dependencies according to [development.md](development.md).
Use the repository's [bundled Chromium setup](browser-tests.md). Run the following from the parent root.

```powershell
npm run build:desktop
npm run build:web
Push-Location apps/desktop
$env:NOTES_PRODUCTION = '1'
npx playwright test --config scripts/playwright.notes.config.ts
Pop-Location
```

For mobile WebKit coverage, install the Playwright WebKit browser and set `NOTES_WEBKIT=1`.
This also exercises creating a note while offline, reloading, and publishing after reconnecting.

The optional Android test uses a dedicated physical test device. Build the fixture with
`apps/native/android/gradlew` from its Android directory using
`--init-script ../scripts/discovery-back-fixture.init.gradle :app:assembleRelease -PnotesTest`.
Install the isolated APK from `app/build-notes/outputs/apk/release` with an empty fixture cache.
Set `NOTES_ANDROID_SERIAL` for the Playwright run. The script checks the foreground package,
uses a temporary ADB reverse mapping on port 18427, tests system font scales 1.0 and 1.3 and
restores the original scale. It uses a local fixture account and no production service.
