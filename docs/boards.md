# Drawing boards

Open **Discover → Drawing boards** (发现 → 画板) and choose **New board**. Give the board
a name, then draw, add text or insert images on the infinite canvas. Edits save automatically.
In a wide window, the button at the top left of the canvas shows or hides the board list. On a
phone, tap the back arrow to search the list by name. On desktop, right-click or long-press the
Discover entry to pin it to the sidebar.

[Organize boards in folders](discover-folders.md) from the list beside the canvas. Moving a board
keeps its drawing and revision intact.

## Where your drawings live

The account directory contains board and folder names, file locations, IDs, revisions, modification
times, version keys and deletion markers. Choose a name you are comfortable storing on the server. The drawing,
embedded images and private salt stay on devices. Keep at least one copy. Clearing a browser
profile or removing the only app with a copy can permanently lose the drawing.

Desktop and Web store boards in IndexedDB. Native uses SQLite. Each store separates accounts
and service URLs. Signed-out desktop drawings stay in their own local collection. Signing in
does not publish them.

Opening the list only refreshes directory entries. To open an uncached board, run the app on
another device signed into the same account with the requested version. The other device
can be on a different page. If no source is available, bring one online and choose **Retry**.
The client preserves any older local copy while it waits.

## Transfers and revisions

- Devices request an exact version with `board-connect` on the existing authenticated channel.
  An encrypted Relay connection can upgrade to direct WebRTC. After validating the length,
  salted SHA-256 digest and scene structure, the receiving device saves its own copy.
- Excalidraw accepts images of up to 4 MiB each after resizing. The full scene can contain
  up to 16 MiB of UTF-8 JSON including embedded images for transfer. Larger drafts stay local.
  Reducing the scene size allows synchronization to resume.
- The client saves locally before submitting metadata. The server assigns the next per-board
  revision. Retries of an acknowledged change are idempotent. Panning, changing tools,
  reopening a drawing or switching the interface language does not publish an edit.
- A rename preserves the version key. If a new drawing is available while you edit, choose
  **Get latest** or keep editing to save a separate board. Competing offline changes and
  simultaneous browser tab edits are preserved as separate boards.
- Deleting a board needs confirmation. Other devices remove their copy on sync. A stale
  deletion cannot erase a newer drawing, and an offline edit survives a concurrent deletion.

## Release order

Apply [the SQL migration](../apps/admin/sql/20261216-board-directory.sql) on existing databases.
Update the protected Kong route and deploy the Go directory service and device gateway before
releasing clients. See [the server contract](../apps/admin/docs/boards.md) for
`GET /api/v1/boards`, `PUT /api/v1/boards/:id` and device pairing. Older clients continue to use
their current APIs. On an older server the new client keeps pending changes locally.

## Verification

Follow [the development setup](development.md), [browser setup](browser-tests.md) and
[editor build instructions](../packages/excalidraw/README.md). From the repository root, run

```powershell
npm run verify:upstream -w @remoteai/excalidraw
npm run build:desktop
npm run check:web
Push-Location apps/desktop
$env:BOARDS_PRODUCTION = '1'
node ../../scripts/test-playwright.mjs --config scripts/playwright.boards.config.ts
Pop-Location
```

Set `BOARDS_WEBKIT=1` with Playwright WebKit installed to include the phone WebKit scenario.
Production checks use the built Desktop and Web assets and the Native editor bundle. The browser
fixtures simulate the account directory and peer discovery while exercising the actual
encryption, Relay frames, WebRTC, editor and local storage.

For physical Android coverage, build from `apps/native/android` with
`gradlew --init-script ../scripts/discovery-back-fixture.init.gradle :app:assembleRelease -PboardsTest`.
Install the isolated APK from `app/build-boards/outputs/apk/release` with an empty test cache.
Set `BOARDS_ANDROID_SERIAL` for the Playwright run. The fixture uses a test account and temporary
ADB reverse port 18427, checks font scales 1.0 and 1.3, then restores the previous scale.
It transfers a board from a browser, edits offline, restarts the app and sends the new revision
to a fresh client while the original browser is closed.
