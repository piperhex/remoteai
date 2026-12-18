# Organizing files in Discover

Notes, Drawing boards, Spreadsheets and Mind Map each have their own folders. In a wide window, use
the button at the top left of the editor to collapse or expand the file list. The file stays open and
the list keeps its search and expanded folders. To close the file, right-click or touch and hold its
selected row and choose **Close file**. On a phone, use **Back** to return to the list.

## Create and move

Use the folder button beside **Root** to create a folder. Right-click or touch and hold a folder to
create a subfolder or a file inside it, rename it or delete it. Where the tool supports imports, its
folder menu also lets you import directly into that folder.

- Drag a file or folder onto a folder. Pause over a collapsed destination to open it. Drag to **Root**
  to move an item out of its folder. Moving a folder also moves its descendants.
- On touchscreens, drag the handle beside the item. Click or tap the handle to choose a destination
  from a list. The current folder, its descendants and duplicate sibling names cannot be destinations
  for a folder move.
- Use the arrows to expand or collapse folders. Search shows matching paths and the contents of
  matching folders. Clearing the search restores the previous expansion state.
- Check the name before confirming a folder deletion. It includes all nested folders and files.
  If a file changed while the prompt was open, review the list before trying again. Resolve conflicts
  and load any missing maps before deleting a folder of mind maps.

## Sync

The account service stores folder names and file locations. Each tool syncs its own hierarchy
independently of its file contents. Folder moves leave the file revision unchanged. Each device
remembers which folders are expanded. Signed-out collections stay separate.

For boards, workbooks and mind maps, apply [the folder migration](../apps/admin/sql/20261218-library-trees.sql)
after the existing file directory migrations. Update the account service and check the protected
[versioned routes](../apps/admin/docs/library-trees.md) before releasing the clients. An older service
continues to handle files. The client saves the folder tree locally until the service supports sync.
Existing files start at the root. Notes retains its existing storage keys and service routes.

## Verification

From the parent checkout, run `npm run test:library -w @codex-switch/desktop` with Web initialized and
[the bundled browser](browser-tests.md) installed. The fixtures exercise real editors and local storage
with isolated account services in desktop local, desktop remote, Web and phone Web layouts.

For the physical Android checks, export the native dependencies and use a fresh installation of the
isolated library fixture. From `apps/native/android` with Node 22, JDK 17 and the Android SDK configured,
set `ANDROID_SERIAL` to the test device and `LIBRARY_SCREENSHOTS` to an absolute output directory. Run

```powershell
.\gradlew.bat --init-script ../scripts/discovery-back-fixture.init.gradle :app:assembleRelease -PlibraryTest -PreactNativeArchitectures=arm64-v8a
adb -s $env:ANDROID_SERIAL install app/build-library/outputs/apk/release/app-release.apk
node ../scripts/test-library-folders-android.mjs
```

The script uses the dedicated `com.codexswitch.mobile.librarytest` package. It checks secondary clicks,
long presses, drag targets, navigation and scrolling in both themes at system font scales 1.0 and 1.3.
It restores the original font scale and removes the fixture's port forwarding on exit.
