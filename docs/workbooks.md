# Spreadsheets in Discover

Open **Discover → Spreadsheets**. Each item in the list is a complete workbook. Select **New workbook**
or **Import .xlsx** to start. Search matches workbook names. Click the workbook name above the ribbon
to rename it. Right-click or touch and hold a list item to rename, import, export or delete a file.
Deleting a workbook requires confirmation. An exported file is independent of the editable copy.

On a phone, opening a workbook fills the screen. Tap a ribbon tab to expand its tools. Narrow windows
combine related commands into menus. The arrow at the top returns to the workbook list. On Android,
the first Back gesture may dismiss the keyboard.

## Editing and formulas

- Select a cell and type, double-click the cell, or use the formula bar. Enter a cell address in the name box
  to move to it. Use the check mark or Enter to accept a change. The cross cancels the current edit.
- Enter numbers in A1 and A2. In another cell, type `=SUM(`, drag from A1 to A2 and press Enter.
  Changing either number updates the sum. Type a function prefix to see suggestions.
- Select **fx** to search for a function. Enter the arguments, for example `A1:A2`, then confirm.
  Leave the arguments empty to pick cells on the sheet. Within a formula, **fx** inserts at the caret.
- Drag the green handle to fill adjacent cells. Relative references move with the formula. Use the arrows
  in the title bar to undo and redo. Use **Home** to change fonts, alignment and number formats.
- Use **+** next to **Sheet1** to add a worksheet to the current workbook. Double-click the tab to
  rename it, or use its right-click or long-press menu. A formula such as `='汇总'!$A$1+B2` can
  refer to a different sheet in the same file. The zoom control is in the status bar.

## Saving and compatibility

The editor saves on this device. Desktop and Web store each account's workbooks in IndexedDB.
Native uses SQLite. Local desktop sessions without an account have a separate local collection.
Remote desktop mode uses storage on the device displaying the editor. Signing in elsewhere does
not transfer these files. Export backups before clearing site data or uninstalling the app.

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

## Verification

See [the local editor package](../packages/xlsx-viewer/README.md) for source verification and builds.
Initialize the optional Web checkout and install Web dependencies for the cross-host test. Use the
repository's bundled [Playwright Chromium](browser-tests.md).

When refreshing only the workbook integration against a Web checkout that already ships newer desktop
sources and fixtures, use `npm run export:web -- --retain-tests --retain-desktop-sources`. Both retained
sets must match the previous snapshot's hashes. The export keeps their original provenance while
refreshing the Vite configuration, shared modules and editor. Use the standard full export when those
desktop sources and fixtures should also be updated.

```sh
npm run test:workbooks -w apps/desktop
```

The tests exercise the actual React pages and editor with local Tauri and network fixtures.
They cover desktop local and remote modes, desktop and phone Web, touch and mouse gestures, file
operations, conflicting writes, formula recalculation, offline reopen and XLSX interchange.
Set `WORKBOOK_SCREENSHOTS` to an absolute directory for screenshots.
To exercise the packaged JavaScript, build Desktop and Web first and set `WORKBOOK_PRODUCTION=1`.
The same tests run against both production outputs and verify the editor's content-hashed URL.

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
