# Spreadsheets in Discover

Open **Discover → Spreadsheets**. Each item in the list is a complete workbook. Select **New workbook**
or **Import .xlsx** to start. Search matches workbook names. Click the workbook name above the ribbon
to rename it. Right-click or touch and hold a list item to rename, import, export or delete a file.
Deleting a workbook requires confirmation. An exported file is independent of the editable copy.

In a wide window, use the button beside **Save** to hide or show the workbook list while editing.
On a phone, opening a workbook fills the screen. Tap a ribbon tab to expand its tools. Narrow windows
combine related commands into menus. The arrow at the top returns to the workbook list. On Android,
the first Back gesture may dismiss the keyboard.

Use [nested folders](discover-folders.md) to organize workbooks. The folder menu lets you create
a workbook or import an .xlsx file into the chosen folder. Moving a workbook keeps its sheets together.

## File previews and recently opened workbooks

Select an `.xlsx` file in an Agent Hub reply to preview it in the conversation sidebar. On phones,
the preview opens in the in-app browser. You can switch worksheets, inspect formulas and zoom while
the workbook stays read-only. Previewing a file leaves the original and any open editor unchanged.

After a successful preview, **Discover → Spreadsheets → Recently opened** shows the last preview
saved on this device for the current account. Open the original again to refresh it. Choose **Save
an editable copy** from a recent preview to create a separate workbook with the usual sync settings.

Use **×** beside one entry to remove it, or choose **Clear recently opened** on the folder and
confirm to remove all previews. Both actions keep the original files and any editable copies.
The folder disappears when empty. Files opened in private browser tabs stay out of this list.
Each device keeps up to 20 previews or 150 MiB in total,
discarding older entries first. Individual previews use the same 50 MiB limit as imports.

## Editing and formulas

- Select a cell and type, double-click the cell, or use the formula bar. Enter a cell address in the name box
  to move to it. Use the check mark or Enter to accept a change. The cross cancels the current edit.
- Press **Alt+Enter** to start a new line in a cell. When you confirm the edit, the row fits its tallest
  cell. Turn on **Wrap Text** to break long lines at the column edge.
- Drag the bottom edge of a row number to set a fixed height. Double-click or double-tap that edge to
  fit the row again, or choose **Home → Format → AutoFit Row Height**. Future edits then resize it automatically.
- Enter numbers in A1 and A2. In another cell, type `=SUM(`, drag from A1 to A2 and press Enter.
  Changing either number updates the sum. Type a function prefix to see suggestions.
- Select **fx** to search for a function. Enter the arguments, for example `A1:A2`, then confirm.
  Leave the arguments empty to pick cells on the sheet. Within a formula, **fx** inserts at the caret.
- Drag the green handle to fill adjacent cells. Relative references move with the formula. Use the arrows
  in the title bar to undo and redo. Use **Home** to change fonts, alignment and number formats.
- Use **+** next to **Sheet1** to add a worksheet to the current workbook. Double-click the tab to
  rename it, or use its right-click or long-press menu. A formula such as `='汇总'!$A$1+B2` can
  refer to a different sheet in the same file. The zoom control is in the status bar.

## Account sync and offline editing

Sign in to the same account and service on both devices. The list refreshes on entry and when
the service announces a workbook change through the [`directories` topic](client-updates.md).
The notification carries no workbook content. Use the refresh button to check immediately. Workbooks
saved under that account before the upgrade join the list automatically. Signed-out desktop
workbooks stay in a separate collection. To move one into your account, export it and import
the file after signing in.

The account service keeps the workbook name, ID, version key, revision, modification time and
deletion marker. Choose a name you are comfortable storing there. The workbook, active sheet
and private salt travel over an encrypted device connection. Listing files does not download
their contents.

- To open or export an uncached file, keep the app running on any device that holds the
  requested version. That device can be on another page. If it is unavailable, bring it online
  and choose **Retry**. Open important workbooks before going offline.
- A downloaded workbook stays available for local editing. Offline changes save on this device
  and resume syncing after reconnecting, including after restarting the app. An older cached
  copy can still open if the latest version is unavailable.
- A new version leaves the current editor intact. Choose **Get latest** to open it. Editing
  an older version or making conflicting offline edits preserves the changes in a separate
  workbook. An offline edit also survives a deletion made elsewhere.
- Renaming a workbook only changes the directory entry. If one device edits the cells while
  another only renames the file, both changes stay together. If both change the name, the first
  name accepted by the service wins. Confirming a deletion removes the workbook on other
  devices as they sync. An offline deletion hides the file immediately.
  If a newer rename prevents deletion, the original device can reopen its cached workbook.

Desktop and Web store copies in IndexedDB. Native uses SQLite. Remote desktop mode uses the
device displaying the editor. **Export backups before clearing site data or uninstalling the
app.** A directory entry alone cannot recover a workbook if every copy has been removed.

## Saving and compatibility

Accepted edits save automatically. Switching files and returning to the list commit the active input
and wait for storage. Invalid input or a failed write stops the switch. Correct or cancel an invalid input.
If storage is full, try exporting a copy before freeing space and retrying. A concurrent edit from another
window is saved as a separate copy instead of overwriting the newer version. Wait for the save indicator
before forcing the app to quit.

Use unencrypted, macro-free `.xlsx` files up to 50 MiB. Imports create local copies. Changes do not
overwrite the original file. Export adds a copy to Downloads and offers the file through the platform's
download or preview mechanism. Desktop and browser downloads still work directly when the local
download history cannot be updated.

The editor runs locally. Desktop and Native bundle its code. On Web, first load the application and
editor while connected. Once loaded, workbook editing, calculation and reopening from the list work
offline. Browser storage limits and available memory still apply.

This is an independent spreadsheet implementation. Some Excel functions, external data connections,
specialized charts and formatting may calculate or render differently. VBA, legacy `.xls` and
password-protected workbooks are unsupported. Check complex files in Excel before replacing originals.
The app's file controls and common function descriptions follow the interface language. The upstream
ribbon uses English for Japanese and Russian. Some additional function descriptions are in English.

## Release order

Apply [the database migration](../apps/admin/sql/20261217-workbook-directory.sql) on existing
installations. Update the protected Kong route and deploy the Go API and device gateway before
releasing the clients. See [the server contract](../apps/admin/docs/workbooks.md) for
`GET /api/v1/workbooks`, `PUT /api/v1/workbooks/:id` and `workbook-connect`. Older servers
leave changes pending locally. Older clients keep their local workbooks and existing APIs.

The receiving device checks the length, salted SHA-256 digest and XLSX signature before saving
an incoming version. A new local save is durable before the client publishes its metadata.
Pending changes and the exact request survive a lost response. A per-file revision check
protects newer work on another device.

## Verification

See [the local editor package](../packages/xlsx-viewer/README.md) for source verification and builds.
Initialize the optional Web checkout and install Web dependencies for the cross-host test. Use the
repository's bundled [Playwright Chromium](browser-tests.md).

When refreshing only the workbook integration against a Web checkout that already ships newer desktop
sources and fixtures, use `npm run export:web -- --retain-tests --retain-desktop-sources`. Both retained
sets must match the previous snapshot's hashes. New retained desktop snapshots include the corresponding
Tauri configuration so the editor refresh leaves installer settings alone. The export keeps their original
provenance while refreshing the Vite configuration, shared modules and editor. Use the standard full export
when those desktop sources and fixtures should also be updated.

```sh
npm run test:workbooks -w apps/desktop
```

Run the sidebar and phone preview flows from the repository root after refreshing Web dependencies.
They cover worksheet navigation, read-only mode, reopening, clearing and removing recent entries.

```sh
npm exec -w apps/desktop -- playwright test --config scripts/playwright.resource-navigation.config.ts
npm --prefix apps/web run test:browser -- \
  --config scripts/playwright.mobile-chat-browser.config.ts mobile-chat-browser.pw.ts
```

The tests exercise the actual React pages and editor with local Tauri and network fixtures.
They cover desktop local and remote modes, desktop and phone Web, touch and mouse gestures, file
operations, conflicting writes, formula recalculation, offline reopen and XLSX interchange.
The sync fixture simulates the directory and device discovery. It exercises encrypted transfers,
offline edits, a missing source, conflict copies, rename, deletion and signed-out isolation.
Set `WORKBOOK_SCREENSHOTS` to an absolute directory for screenshots.
To exercise the packaged JavaScript, build Desktop and Web first and set `WORKBOOK_PRODUCTION=1`.
The same tests run against both production outputs and verify the editor's content-hashed URL.
For sandbox startup on WebKit, install the bundled engine with `npx playwright install webkit`,
set `WORKBOOK_PRODUCTION=1` and `WORKBOOK_WEBKIT=1`, then run
`npm run test:workbooks -w apps/desktop -- workbooks-startup.pw.ts`. This covers the desktop web
server's per-response script nonce, a failed preload, a stalled script request and a frame that loads
without sending its startup message. Recovery tests check that retry opens the intended workbook once.
The macOS app also requires the packaged workbook asset directory in its platform script policy.

For a round trip with installed Windows Excel, run the following from the repository root in PowerShell.
The script creates its own two-sheet sample. The Web test edits the sample and exports a separate file.
Excel reopens the output and checks values, references, formatting, a chart, a comment, frozen panes,
filtering, validation and conditional formatting.

```powershell
& .\packages\xlsx-viewer\scripts\excel-fixture.ps1 -Operation Create
$env:WORKBOOK_EXCEL_DIR = (Resolve-Path .artifacts/excel-integration).Path
npm run test:workbooks -w apps/desktop
& .\packages\xlsx-viewer\scripts\excel-fixture.ps1 -Operation Verify
```

For Android, use an available physical test phone. The separate test build uses a fixture account,
the production router and a bundled WebView. It requires ADB, a generated Android project and the
system documents picker. Run the following from `apps/native` after installing its dependencies.
The script temporarily sets font scales 1.0 and 1.3 and restores the original scale in cleanup.

```powershell
$env:ANDROID_SERIAL = '<test device serial>'
$env:WORKBOOK_SCREENSHOTS = (Resolve-Path ../../.artifacts/excel-integration).Path
$env:NODE_ENV = 'production'
node scripts/expo.cjs prebuild --platform android --no-install
Push-Location android
.\gradlew.bat :app:assembleDebug -I ../scripts/workbooks-fixture.init.gradle -PreactNativeArchitectures=arm64-v8a
Pop-Location
adb install -r android/app/build-workbooks/outputs/apk/debug/app-debug.apk
node scripts/test-workbooks-android.mjs
```

For the cross-device test, start in the repository root with the same generated Android project
and a free test phone. The separate `workbooksynctest` installation needs an empty test cache.
The test uses temporary ADB reverse port 18427 and restores the original font scale. It opens a
workbook from Web, closes the source, edits on Android offline, restarts and serves the saved
formulas to a fresh desktop client.

```powershell
$env:WORKBOOKS_ANDROID_SERIAL = '<test device serial>'
$env:NODE_ENV = 'production'
Push-Location apps/native/android
.\gradlew.bat :app:assembleDebug -I ../scripts/discovery-back-fixture.init.gradle -PworkbookSyncTest -PreactNativeArchitectures=arm64-v8a
adb -s $env:WORKBOOKS_ANDROID_SERIAL install -r app/build-workbooksync/outputs/apk/debug/app-debug.apk
Pop-Location
npm run test:workbooks -w apps/desktop -- workbooks-android.pw.ts
```
