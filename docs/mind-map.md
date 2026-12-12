# Mind maps and logic charts

Open **Discover → Mind Map**. On a fresh canvas, pick a structure to start in the current sheet.
Use **+** next to the tabs to add an independent diagram. Existing single-tree maps open as the first
sheet and keep their topics, folding state and attachments.

## Sheets and navigation

- Select a tab or open the sheet list from the title. On a phone, the current tab opens the list.
- Double-click a tab to rename it. Drag it to reorder the sheets. Right-click or long-press a tab for
  rename, copy, move and delete. The sheet menu also provides these commands without dragging.
- Deleting a sheet requires confirmation. There must always be one sheet. Undo can recover a deleted
  sheet while the workbook is open. Up to 80 edits share one undo history across sheets.
- Within an open workbook, each tab remembers the selected topics, pan and zoom when space permits.
  The last active sheet is remembered on that device. Switching tabs alone does not change cloud history.
- Use the inspector to change structure or switch a logic chart between right and left.
  **Move to new sheet** moves a branch and leaves a link in its place. The insert menu can link topics
  or point to another sheet. Web links require confirmation before opening.

## Topic editing

Right-click or long-press a topic for its commands. Select adjacent siblings before creating a summary.
Drag either summary handle to change its range. Select the summary and add a child to continue the diagram.
To draw a relationship, select the source, choose the relationship command, then select its destination.
Drag the control points to change the curve.

Double-click blank canvas to create a floating topic. Drag a branch onto the canvas to detach it, or onto
a topic to change its parent. Drag a side handle to set a topic's width and double-click it to restore auto
width. Paste an image onto the selected topic or drop one onto a specific branch in supported browsers.
Use the file picker on devices without clipboard or drag support.

| Shortcut on Windows | Effect |
| --- | --- |
| Tab or Insert | Add a child, including a child of the selected summary |
| Enter or Shift+Enter | Add a sibling after or before the selection |
| Ctrl+Enter | Insert a parent |
| Shift+Tab | Promote one level |
| F2 or Space | Edit the selected topic |
| Shift+Enter while editing | Insert a line break |
| Escape while editing | Cancel the text change |
| Delete or Ctrl+Delete | Remove the branch or keep its children |
| Arrow keys | Navigate the structure |
| Alt+Up or Alt+Down | Move a sibling |
| Ctrl+/ | Fold or unfold a branch |
| Ctrl+Shift+R, Ctrl+Shift+B, Ctrl+Shift+S | Relationship, boundary, summary |
| Ctrl+1 through Ctrl+9 | Set or clear priority |
| Ctrl+F | Find, jump to or replace topic titles |
| Ctrl+Z, Ctrl+Y | Undo, redo |
| Ctrl+0, Ctrl+R | Fit the diagram, center the root |
| F5, F11 | Present slides, enter focus mode |

The zoom menu includes more shortcuts and gives access to controls hidden at narrow widths. Some host
browsers reserve keyboard shortcuts. Use the corresponding buttons or context menu in those cases.

## Saving and exchanging files

Edits save locally. With account sync enabled, the app also sends the workbook to the existing mind map
endpoint. A conflict affects the entire workbook. If both versions contain useful changes, export the local
workbook before accepting the server copy, then import the file as additional sheets and reconcile them.

- **Xmind** exports all sheets. Import appends sheets and gives their topics new IDs. It reads modern,
  unencrypted ZIP files with `content.json`. Standard topics, labels, notes, links, compatible boundaries,
  summaries and relationships are supported. A different editor can render styles differently.
- Additional Remote AI settings such as tasks, custom curves and formulas are restored when importing
  an unchanged export. If another editor rewrites the content, its standard data takes precedence.
  The Xmind exchange does not transfer attachments. Keep the originals on a device that holds them.
- **PNG** captures the displayed sheet beyond the viewport, respecting folded branches and drill-down.
  **Markdown** exports the active sheet as an outline. Indentation in pasted outlines creates child topics.

### Storage compatibility

The shared controller stores a plain tree for a basic, unnamed two-sided sheet. A richer document uses a
`remoteai_workbook_v2` root containing the real sheet roots followed by numbered `remoteai_index_` chunks.
This keeps attachment lookup and revision handling compatible with the existing service. The index holds
sheet settings and annotations. Only validated settings cross the editor bridge. Upgrade all devices before
editing a workbook on them. Older clients only understand the plain-tree format.

The existing endpoint accepts 512 KiB per request, 4,000 tree nodes including the container and index,
64 levels from the top-level root, 16 KiB of UTF-8 per topic and 256 distinct attachment hashes.
Each file is limited to 16 MiB. A sync size warning means the document is saved locally and needs to be
reduced before it can sync. A save error means the previous valid local version remains. Undo or reduce
the edit before leaving. Files are recovered separately from other devices signed into the same account.

## Verification

Use the [bundled browser setup](browser-tests.md), initialize Web and install its dependencies before
the browser suite. The tests use isolated storage and simulated account and relay services.

```powershell
Set-Location apps/desktop
npx vitest run --config scripts/vitest.config.ts src/pages/discovery/mindMap.test.ts
npx playwright test --config scripts/playwright.mind-map.config.ts
npx playwright test --config scripts/playwright.chat.config.ts remote-gui.pw.ts -g "mind map preserves"
```

For Android, use a dedicated physical arm64 test device with the screen unlocked. Build the isolated
fixture using JDK 17, then select the test device via `ANDROID_SERIAL`. The fixture uses an offline account,
requires an unused reverse port 18427, temporarily exercises system font scales 1.0 and 1.3, and restores
the initial scale on completion. The APK has a distinct package ID. It does not replace the regular app.

```powershell
# From apps/native/android
$env:NODE_PATH = (Resolve-Path ../node_modules).Path
$env:NODE_ENV = "production"
.\gradlew.bat :app:assembleRelease -I ../scripts/mind-map-fixture.init.gradle -PreactNativeArchitectures=arm64-v8a
adb -s $env:ANDROID_SERIAL install -r app/build-mind-map/outputs/apk/release/app-release.apk
node ../scripts/test-mind-map-android.mjs
```

Desktop and Web captures are written to the parent `.codex-tmp/mindmap/verified` directory.
The Android script writes to `apps/native/.codex-tmp/mind-map` unless `MIND_MAP_OUTPUT` is set.
