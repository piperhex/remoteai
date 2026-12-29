# Android secondary display

Open **Discover → Android display** in the existing dashboard. Apps open in tabs next to the
device and app list. The desktop client can use this computer or a connected computer.
Desktop Web uses the selected computer. No system shortcut, tray item, desktop scrcpy client
or installed phone app is needed.

The computer picker at the top of the sidebar is independent of Agent Hub. Your choice is saved
locally for this account and server, including a switch back to this computer. Returning to the page
or reopening the app restores that choice. If the computer goes offline, wait for it to reconnect or
choose another computer. Each computer keeps its own Android device selection.

Press the mouse wheel over the app to go back. Right-clicking the image does nothing by default.
Right-clicking an app in the sidebar or a tab still opens its menu.
Roll the wheel to scroll. In apps that support two-finger gestures, hold **Ctrl**
and roll up to zoom in or down to zoom out around the pointer. Release **Ctrl** to scroll again.
The toolbar zoom changes the size of the preview separately. To use remote input and pinch gestures,
update Remote AI on the computer connected to the phone as well as the viewing client.

## Key mapping

Open an app and choose **Key mapping** (the gamepad icon) in its toolbar.

- Choose **Add mapping**, press a single key, then select an Android action such as **Back**,
  **Enter** or a direction. You can also press the middle or right mouse button in the key field.
- To target an on-screen button, click its position in the preview and press a key.
  Select the marker and click again to move it, or use the arrow keys for fine adjustments.
  Edits in the preview never tap the app.
  Points use a fraction of the image width and height, so they follow changes in preview size.
  If an app rearranges its controls after rotation, move the points to match the new layout.
- Choose **Save**. The change takes effect immediately. With the app image focused, hold a mapped
  key to keep a finger down and release it to lift. Only one direct touch or drag can be active
  at a time. Switching focus releases held controls.
- Turn off **Enable custom mappings** to type normally without losing assignments. The default
  middle-click shortcut remains available while mappings are paused. Choose **Restore defaults**
  and **Save** to remove custom assignments. **Cancel** discards unsaved edits.

The viewer saves mappings locally for each account, computer, Android device and app. They follow
the app into a detached window on the same client. Other browsers and computers keep their own settings.
The primary button still taps and drags. Tab and Esc retain their focus and navigation functions.

## Connecting a device

1. Select the computer that will connect to the phone. If it cannot find ADB, choose **Install ADB**
   after reviewing the [Android SDK license](https://developer.android.com/studio/terms).
   The selected computer downloads ADB from Google, installs it for Remote AI and refreshes the device list.
   This works from the local dashboard, a remote dashboard or desktop Web. Older hosts and unsupported
   platforms can still use a manual [Platform Tools](https://developer.android.com/tools/releases/platform-tools)
   installation followed by **Retry**. Use Android 10 or later with secondary-display support.
2. For USB, enable USB debugging and approve that computer on the unlocked device. For wireless
   debugging, put the phone and host on the same private network. In connection management, choose
   **Pair** and enter the address, port and six-digit code from the pairing dialog on the phone.
   Then use **Connect** with the address and port from the main wireless debugging screen. These ports
   can differ. Pairing codes are sent to adb over stdin and are never stored in the workspace.
3. Select a device. Search by name or package. Click a row to start an app or return to its existing
   tab. Right-click, touch and hold, or open the row menu for orientation, favorites, app information,
   configuration, restart, close and uninstall. Refresh the catalog if you changed apps outside Remote AI.
4. Choose **Switch to landscape** or **Switch to portrait** in the toolbar to resize just the selected
   Android display. The other tabs and phone screen keep their own orientation. You can also change
   direction under **More → Display settings** and preview the width and height before applying.
   Drag the right edge to change the width, the bottom edge to change the height, or the lower-right
   corner to change both. The preview shows the new resolution. Release to apply it without restarting
   the app, or press Esc to cancel. You can also focus an edge and use the corresponding arrow keys.
   Changing the size this way switches the selected tab to **Custom resolution**. To follow the window
   size again, select **Match window size** in **Display settings**.
   Use the toolbar to fit or zoom the image, save a PNG, adjust playback or expand the player.
   Drag the divider or use its arrow keys to resize the sidebar. Double-click restores its initial 264 CSS pixels.
5. Close a tab to release the corresponding display. If you close the selected tab, another live
   app takes its place when available. An interrupted tab remains available for restart. The running
   filter and count include only connected sessions on the selected device.
6. Close all tabs on a wireless device before disconnecting it. Leaving Discover, switching tools and
   hiding the page preserve running apps. Completely exiting the host releases all displays.
   Reopening the process starts a fresh session.

Apps start in portrait the first time. To start directly in landscape, right-click or press and hold
an app and choose **Open in landscape**. The client remembers the last applied orientation on this
computer or browser, separately for each account, host, Android device and app. Reopening an app uses
that direction with the default resolution. A running app keeps its own display settings. Automatic
resolution follows the available space while keeping the selected orientation.

The device determines how many displays and encoders can run concurrently. Some applications prevent
capture, restrict secondary displays, reuse a task on another display or force a particular orientation.
Protected content may appear blank. A transport failure can terminate an Android display. The disconnected
tab stays available for an explicit restart. A restart may discard unsaved state. Remote AI never
force-stops a package, changes the phone volume or enables phone debugging on behalf of a user.

## Using a display with the phone screen off

On Android 13 and later, Remote AI keeps each open virtual display active while the phone screen
can turn off normally. This prevents Android's inactivity timeout from blanking the app and
stopping touch input. It also applies to background tabs so that switching back works. Close
unused tabs to save battery. The session ends when you close the tab or exit the host.

Update Remote AI on the computer connected to the phone. Save your work and reopen any existing
tabs to use the change. Remote AI does not unlock the phone or change its screen timeout, charging
or battery saver settings. Android 10–12 lack a separate power group in the bundled scrcpy server,
so Remote AI leaves their existing timeout behavior unchanged. Device power policies and individual
apps can still limit performance or pause an app when the phone locks.

## How the host finds ADB

The host checks `platform-tools/adb` under `ANDROID_HOME`, `ANDROID_SDK_ROOT` and standard per-user SDK locations,
then its private installation and finally `adb` on `PATH`. An existing installation needs no download.
Setup never changes the SDK, the system path or the phone's debugging settings.

The optional `adbInstall` field on a missing-ADB state advertises host support. Only an explicit
`installAdb` request starts setup. The request takes no URL, command or path. A single job per host
survives switching computers or closing the page. The host includes progress and failures in device
state updates. A retry starts a new download only after the previous attempt has ended.

The host pins Platform Tools 37.0.3 for Windows x64/ARM64, macOS Intel/Apple silicon and Linux x64.
For an update, check the stable channel in Google's [SDK repository](https://dl.google.com/android/repository/repository2-3.xml),
review the archive sizes, digests and runtime dependencies, and update `crates/android-display/src/adb_install/archive.rs`.
Setup verifies the byte count and SHA-256 before extracting only ADB, its libraries, notices and version metadata.
It runs `adb version` in a staging directory before publishing under the user's local application data
in `dev.codex.switch/android-display/platform-tools-37.0.3`. The desktop bundle contains no ADB archive.

| Host | Download | Extracted ADB files |
| --- | ---: | ---: |
| Windows | 7.81 MiB | 9.53 MiB |
| macOS | 15.83 MiB | 22.47 MiB |
| Linux | 9.13 MiB | 13.17 MiB |

These figures use the pinned ZIP sizes and uncompressed file lengths. They exclude filesystem overhead
and apply only to the on-demand installation.

## Typing with the computer's input method

The phone keyboard is the default. On Android 12 or later, click the keyboard icon in the toolbar
or open **Display settings** for the app. Enable **Use the computer’s input method**. Save any work
before choosing **Apply and restart**. Only that app's secondary display restarts. The selected
keyboard is remembered on this client for each account, host, phone and app. If the option is disabled,
check the Android version and update Remote AI on the computer connected to the phone.

Click an editable field in the app. With Microsoft Pinyin, type `beijing` and choose 北京 on the
computer. The composition and candidate keys stay local. The app receives the selected text once,
and its on-screen keyboard stays hidden. Backspace, arrows and selection shortcuts still operate in
Android. Explicit paste sends plain text. The phone's keyboard settings and clipboard are unchanged.

The device helper checks the target display, window, app and focused field for every edit. When Android
reports a container as focused, only one editor in that view may receive the text. A web page can still
report its own focus after you return to a native reply box. The helper checks which view has keyboard
focus and leaves the text untouched if the field is ambiguous.

On some phones, Settings opens its search box in a separate system app. Computer input works there
when Android identifies the system search activity in the same Settings task on the secondary display.
Switch back to the phone keyboard if the device cannot confirm this.

Android's accessibility editing actions replace the current selection. If an editor resets the cursor
to the beginning, the helper restores the insertion point.
It can carry that correction over to the next edit for up to five seconds in the same unchanged field.
A tap or navigation key cancels the correction. The helper never retries a text replacement.

Existing text stays on the device. Each edit is limited to 4096 UTF-8 bytes. Password fields, editors
without reliable selection data and some custom controls cannot use this feature. If the field cannot
accept text, click a supported field or turn the option off to return to the phone keyboard.

## Installing and uninstalling apps

Select the computer and Android device first. The robot icon in the sidebar opens the same app list
as **Discover → Android display**. Local desktop, remote desktop and desktop Web use the same controls.

- Choose **APK** next to the search field. Select a single trusted `.apk` file of up to 2 GB on the
  computer running the client or browser. Verify the file name, size and target device before confirming.
  Installing a compatible update replaces the existing version. You can cancel while the file transfers.
  Once installation starts, watch the device for any approval prompt.
- To uninstall a downloaded app, open its **…** menu, right-click or touch and hold the row. Choose
  **Uninstall app** and check the app name, package and target. Confirming removes the app and its data
  for the selected Android user. System apps cannot be uninstalled here. To end just the display,
  choose **Close session** instead.
- After success the list refreshes automatically. An uninstalled app loses its open display, favorite
  and recent entry. Only apps with a launcher entry appear in the list. If the result is unclear,
  refresh the list before trying again. A failed list read can retry once without repeating the operation.

An older computer can still display apps. Update Remote AI on that computer to enable app management.
If the active Android user cannot be verified, the controls stay disabled. APK transfers use the
existing authenticated display connection and a temporary file on the selected host. A cancelled or
expired transfer is discarded. The host rechecks the active user before applying a change and verifies
the app is a third-party package again before uninstalling it.

## Moving tabs

- Drag a tab along its strip to reorder it. As in the built-in browser, the tab follows the grab
  point and its neighbors slide aside. Hold it near either edge to reveal more tabs in an
  overflowing strip, or use the mouse wheel. Drag it away to make a new window. Drag over another
  Android display strip to preview the insertion point and release to join that window. The empty
  strip on the main page also accepts tabs. Press Escape to cancel, including from the Web preview.
  If you were typing in the app before starting the drag, you can continue typing after cancellation.
  Even a window with one app keeps its tab and controls.
- Right-click or touch and hold a tab for the same destinations. From a detached window, **Open
  main page** brings back the original workspace. Picking a running app in the list activates the
  window that owns it. Windows are grouped by computer. Tabs from different phones on that computer
  can share a window. Signing in or switching cloud accounts keeps local tabs in their current
  windows. Favorites, recent apps, playback levels and saved tab order follow the selected account.
  Connecting to a different computer never moves the apps to that host.
- Close the window to choose between moving all its tabs back, ending its sessions, or cancelling.
  Moving the last tab away closes the empty window automatically. Closing the tab itself ends that
  app's session. An interrupted tab can also return to the main page without restarting the app
  or waiting for video from the unavailable device. Desktop remembers window size, position and
  maximization by window number. It preserves the normal size when reopening a maximized window
  and saves the current bounds before a drag or a switch to full screen.
  Positions are clamped to available monitors where the system permits placement. Tab order uses
  the device and package.
  Startup never launches apps or opens windows merely because their past ordering or placement is known.
- Window lookup uses the native dashboard even when it also hosts hidden browser pages. Only the
  primary dashboard WebView can coordinate transfers. Windows uses native screen coordinates,
  including negative monitor origins and per-monitor DPI.
  Captured pointer events drive movement. There is no global mouse polling loop. macOS and X11 use
  a shared logical desktop for positioning and the target window's backing scale for hit testing.
  On Wayland the compositor controls placement, so drag within a strip
  and use the tab menu to detach or merge across windows.
- Desktop Web needs pop-up permission and a secure context with WebCodecs. Browser window positions
  are approximate. Focus, cross-screen placement and moving windows depend on the browser. Use the
  menu when a destination cannot be reached by dragging. Always-on-top is desktop only. The in-page
  close button offers the full choice. Closing a pop-up from the browser returns its tabs to the
  main page. Keep the opener available for an authenticated connection to the selected computer.

## Session ownership and media

- `crates/android-display` owns a process-wide Rust manager shared by the desktop commands and hosted
  request worker. Launch is serialized and idempotent by ADB serial and package. Each app gets a UUID,
  scrcpy server, random SCID, virtual display, control socket and video socket. A temporary ADB forward
  uses a dynamically assigned port and is removed after the sockets connect. Unique server and helper
  files are removed when the session ends while the phone is reachable.
- On Android 13 and later, the host starts and restarts each display with scrcpy's
  [`keep_active=true`](https://github.com/Genymobile/scrcpy/blob/v5.2/doc/virtual-display.md#flex-display) option.
  The server reports activity to its display group every four seconds until the process ends.
  All Android versions keep `power_on=false`.
- A short-lived Android helper loads launchable packages, labels, versions and launcher icons. The host
  caches the catalog and pages the response. The sidebar renders only visible rows plus a small overscan.
  The UI remembers the device, selected session, favorites, recent apps and volume locally. It retrieves
  live sessions through the host's `guiAndroidDisplayV1` state subscription. The host checks devices
  every five seconds, or every second during ADB installation, and sends changes. An older host can
  supply a one-time snapshot. The refresh button remains available.
- Each visible workspace in `shared/android-display` mounts one player for its selected tab. The host
  issues a fresh viewer token on attachment. Every media read and input batch carries the session ID,
  token and monotonically increasing sequence number. A new attachment invalidates its predecessor
  and releases held keys and touch input.
  A late detach only affects its own token. A lost viewer expires after eight seconds, checked every two
  seconds. Expiration stops audio and input while keeping the app and display.
- The desktop Rust workspace manager tracks ownership, selection, drag and renderer bindings separately
  from the session manager. Only an explicit tear-off opens a Tauri WebView. The separate desktop
  entry `android-display.html#android-display/<workspace-id>` loads the player without starting a second
  dashboard. It creates its own Canvas, decoder and input mapping. The main WebView handles session
  operations for the group.
  A registered local guest can read compressed binary media directly with its own binding. Remote
  guests use a per-window BroadcastChannel to the authenticated client. No video is re-encoded.
- While dragging an active tab, a provisional window can receive a single copy of the painted pixels,
  scaled to at most 640 pixels on the longer side. This still does not count as a decoded frame and
  cannot enable input. Dragging a background app uses its icon and name without waking its decoder.
- A move reserves the destination and freezes the source picture. The target can read media before
  it has input control. A paint of its first decodable frame and a matching transfer and viewer token
  commit the move. On failure, the source obtains a fresh binding. Cancellation, stale tokens, a lost
  window and app disconnection never trigger an app launch or close. A lost source's tabs return
  to the main workspace. If a hovered strip disappears before release, the gesture is cancelled.
  A late release cannot open an unintended window. An abandoned native drag expires after 90 seconds
  and a pending first frame after 18 seconds, even if JavaScript can no longer finish the transfer.
- If a native window cannot display its close dialog within five seconds, the desktop host recovers
  its tabs in the main workspace. Once the dialog opens there is no deadline for a decision.
  If a local media read was still active, the host hides that window, revokes its specific viewer
  token and allows its last response to drain before destroying the window.
  A full-screen detached window keeps that state across a WebView reload. Escape restores its normal
  layout. Hidden tab strips cannot receive drops.
- The scrcpy 5.2 control channel supports display resizing and video reset. It has no encoder pause
  or live frame-rate command. The encoder reads its frame-rate cap and bitrate at startup. Closing
  its sockets would end the display. To preserve the running app, the host keeps reading video and
  discards frames for inactive tabs. Those tabs have no frontend media loop, decoder, Canvas draws
  or audio graph. Background encoding can still use phone power and USB or Wi-Fi bandwidth.
  Reattachment requests a video reset, skips dependent frames until a key frame and includes current
  codec configuration with each key frame. A queue reset discards incomplete packets on both ends.
  The decoder requests recovery after 1.8 seconds without the required frame, with up to three retries.
- The host bounds a viewer queue at 36 packets or 3 MiB, allowing a single larger key frame. Video
  overload restarts the dependency chain and excess PCM can be dropped. Reads return at most 256 KiB,
  including a reset flag, with an 850 ms idle timeout. A 17-byte big-endian header carries type, size,
  dimensions and timestamp. Packets may span reads. When a burst fills six WebCodecs input slots,
  the viewer stops reading and waits up to 200 ms for a dequeue event before requesting recovery.
  Closing or suspending that viewer cancels the wait. Local Tauri uses a binary response. Remote requests
  use the existing authenticated GUI channel with base64 batches and the `androidDisplayV1` capability.
  If a sent media read has no response after 2.5 seconds, the client can ask once for the same batch
  with the same request ID, viewer token and sequence. The first reply wins. The read expires after
  seven seconds or on detach. This recovery does not resend input or app commands.
  An older remote host prompts for an update. It cannot silently redirect operations to a local device.
- The viewer needs WebCodecs in a secure context. It prefers H.264 Annex B with the stream's actual
  SPS profile and can select VP8 when H.264 decoding is unavailable. The player preserves aspect ratio,
  centers the canvas and scales input to the decoded frame. Browser fullscreen expands only that panel.
  WebViews that reject fullscreen use a fixed in-page panel. Zoom scrolls only inside the video area.
- Default launch uses 720 × 1280, 300 DPI, up to 60 FPS and 6 Mbps. The flex display protocol supports
  live width and height changes. Automatic sizing aligns dimensions to eight pixels and preserves
  orientation. Changing DPI, frame-rate cap or bitrate explicitly restarts only the selected session.
  The performance overlay updates once a second. It divides frames actually drawn by the elapsed
  time over the last five samples and uses a small rounding margin to avoid flicker. Abrupt
  changes and decoder resets start a new measurement. A second without a draw reports zero
  immediately. The bitrate reading still covers only the latest interval.
- The viewing computer checks window ownership before forwarding input. On the remote host, each viewer
  is bound to its authenticated connection, display and active video lease. A local window on that
  host is unnecessary. Changing viewers releases both held contacts and rejects late input.
  Ctrl+wheel sends paired coordinates for two scrcpy touch IDs to sessions advertising `supportsPinch`.
  Plain wheel input and older sessions use scroll events.
- Android Home, Recents and device volume keys can affect other displays and are disabled. Back, mouse,
  wheel and physical key events go through the selected display's control channel. The default keyboard
  relies on the Android key map. Computer input sends committed text over a private ADB pipe after
  checking the same session, viewer and sequence as other input. Neither mode synchronizes clipboards.
- On Android 13 and later, a separate playback helper requests only media and game playback from the
  selected package's unique application UID. Capture is scoped to the UID, which can include another
  activity of the same package. Shared or system UIDs are ineligible. Firmware or application policies
  can prevent audio. Failure leaves video usable, with no device-wide capture fallback. Allowed playback
  is stereo 48 kHz signed 16-bit PCM. The viewer controls its own gain. When several windows share
  one workspace group, only the focused window plays its selected tab's audio. Changing focus leaves
  the saved playback volume intact.

## Dependencies and checks

The unchanged [scrcpy-server-v5.2 release](https://github.com/Genymobile/scrcpy/releases/tag/v5.2) is
embedded in the Rust crate. Its SHA-256 is `24c077cb675b72adfa759e9d46a561585201a999fba172e196de85c71aae7e56`.
The desktop bundle includes the [Apache 2.0 license](../apps/desktop/src-tauri/resources/android-display/scrcpy-LICENSE).
The corresponding source revision is `ac19d5fc07d4fa6c14afd90c9f882952f7a5b59b`. Review the upstream
[protocol](https://github.com/Genymobile/scrcpy/blob/v5.2/doc/develop.md),
[virtual displays](https://github.com/Genymobile/scrcpy/blob/v5.2/doc/virtual-display.md) and
[audio](https://github.com/Genymobile/scrcpy/blob/v5.2/doc/audio.md) before changing versions.
The server handshake, startup messages, control opcodes and helper APIs are version-specific.

Builds consume checked-in server and DEX assets. To regenerate the helper from `agent/*.java`, set
`ANDROID_HOME` for Android SDK platform 36 and Build Tools 36.0.0 and use JDK 17. Run the first command
without `--check` after changing the Java code. The check compares the packaged DEX with the source
and runs host-side Java tests for selection ranges, text limits, passwords and numeric fields.

```powershell
node crates/android-display/scripts/build-agent.mjs --check
cargo test --locked --manifest-path crates/android-display/Cargo.toml
cargo clippy --locked --manifest-path crates/android-display/Cargo.toml --all-targets -- -D warnings
npm run check:rust
npm run check:boundaries
npm run test:typecheck -w @codex-switch/desktop
npm run build:desktop
npm run check:web
```

The connection-management suite covers legacy hosts, setup, download, verification and installation
failures, retry, automatic device refresh, USB authorization, offline devices and wireless pairing with
a simulated host. It never starts ADB. Initialize the Web submodule, install its dependencies and use
[bundled Chromium](browser-tests.md).

```powershell
npm run test:android-display -w @codex-switch/desktop -- android-display-devices.pw.ts
npm run test:android-display -w @codex-switch/desktop -- android-display-hosts.pw.ts
npm run test:android-display -w @codex-switch/desktop -- android-display-packages.pw.ts
```

The opt-in installer check downloads the pinned archive, runs only `adb version` in a temporary directory
and verifies recovery from a missing executable. Run it with
`cargo test --locked --manifest-path crates/android-display/Cargo.toml --lib live_install_uses -- --ignored`.

For the Windows installation test, build the desktop frontend and the Tauri test executable as described
below, then run the following command without any phone setup. The driver starts the production UI in
WebView2 with an isolated profile, downloads the real package and checks that ADB remains available after
a reload. A loopback test server returns an empty device list. The driver removes the test profile at exit.

```powershell
node apps/desktop/scripts/test-android-display-native.mjs '<path-to-codex_switch_lib_tests.exe>' --install-adb
```

The package tests cover the sidebar shortcut, confirmation, cancellation, failure and the refreshed list.
For an actual installation and removal, boot an isolated test emulator as Android user 0. Set
`REMOTEAI_ANDROID_EMULATOR` to its `emulator-<port>` serial and run
`node crates/android-display/scripts/test-packages.mjs` with the SDK and JDK described above.
It builds a disposable signed launcher APK, exercises all three clients and checks for removal.
After building the Windows production frontend and Tauri test executable as described below,
append `--webview2 <path-to-codex_switch_lib_tests.exe>` to the same command for a native run.
That variant switches languages, launches the installed app and verifies that uninstalling the running
app also closes its session. Its screenshots are in `.artifacts/android-tabs/webview2/emulator/`.
If other tests are running, set `REMOTEAI_ANDROID_TEST_PORT` to the first of two free consecutive ports.

For the opt-in hardware suite, use an authorized test phone with Google Calculator and Clock. The UI
test clicks calculator keys and sends keyboard input. Use a device with no unsaved work in those apps.
Use the same browser setup as the connection-management suite.

```powershell
$env:REMOTEAI_ANDROID_SERIAL = '<test phone serial>'
$env:REMOTEAI_ANDROID_FIRST = 'com.google.android.calculator'
$env:REMOTEAI_ANDROID_SECOND = 'com.google.android.deskclock'
cargo test --locked --manifest-path crates/android-display/Cargo.toml --test physical -- --ignored --nocapture
cargo build --locked --manifest-path crates/android-display/Cargo.toml --example test-host
npm run test:android-display -w @codex-switch/desktop -- android-display.pw.ts
npm run test:android-display -w @codex-switch/desktop -- android-display-resize.pw.ts
npm run test:android-display -w @codex-switch/desktop -- android-display-tabs.pw.ts android-display-recovery.pw.ts
```

Set `REMOTEAI_ANDROID_VP8=1` to test VP8 in the Rust hardware test. Use
`REMOTEAI_ANDROID_HANDOFF_ROUNDS=20` to exercise repeated viewer changes, late detaches, invalidated
input tokens and key frame recovery while both virtual displays remain alive. The Playwright suite runs the
dashboard with an IPC fixture and the Rust test host, plus the remote dashboard and desktop Web with a
local encrypted relay fixture. It exercises actual phone video and sends mixed touch and keyboard
input only to Google Calculator. It verifies the same calculation on both keypads, live resizing,
orientation after reopening, and applying a change from display settings.
It also simulates one interrupted tab in the test host's state
response, leaving the ADB connection intact. Set `REMOTEAI_ANDROID_CATALOG_ONLY=1` for a catalog-only
run of `android-display.pw.ts` without launching apps. Keep both package variables set and use a searchable
installed app such as `com.google.android.deskclock` for the first one. Screenshots are written under
`.artifacts/android-display/screens/`. The separate ignored Tauri test
`android_display::tests::physical_app_media_is_a_binary_tauri_response` checks the binary IPC response.
On an isolated Android 13+ emulator, set `REMOTEAI_ANDROID_EMULATOR` to the emulator serial and run
`node crates/android-display/scripts/test-audio.mjs`. The script installs two temporary test apps,
measures their different test tones while switching viewers, and removes the apps in a finally block.

To exercise the Windows production frontend with native WebView2 and the actual Tauri commands, keep the
same test variables and connect only the selected test phone. For an emulator, the driver selects its
explicit `emulator-<port>` serial even if a phone is connected. Build the desktop frontend and Rust
test executable, then pass the executable path printed by Cargo to the driver.

```powershell
npm run build:desktop
cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --locked --test codex_switch_lib_tests --no-run
node apps/desktop/scripts/test-android-display-native.mjs '<path-to-codex_switch_lib_tests.exe>'
```

Append `--resize` to the last command to test just the three resize handles with Google Calculator.
This checks the decoded frames, the live session and Android's reported display dimensions after each
drag, and confirms that the primary display retains its original resolution.

The isolated test profile uses the configured main window and a loopback preview of the production bundle.
It keeps a hidden browser tab in the dashboard during reordering, cross-window drops and menu transfers.
It verifies native input, video, cancellation, pinning and closing. It also checks invalid drops,
minimizing a drop target, loss of the preview window, a missing decoder, switching to full screen
immediately after restoring a window, two consecutive maximized restores and recovery when the main
WebView cannot show a close dialog. A second monitor enables cross-screen checks at different scales.
It also switches all four interface languages, reloads the WebView with enlarged text and exits with
two running tabs through the application's shutdown worker. Set `REMOTEAI_ANDROID_CLOSE_SESSIONS=1`
to explicitly end the two test sessions from the grouped window instead. To test two devices, attach
the phone and an isolated emulator with Clock, set `REMOTEAI_ANDROID_SECOND_DEVICE` to its
`emulator-<port>` serial and use the same driver. It opens Clock on both devices, moves the emulator's
tab and closes only that session before continuing the phone tests. On a dedicated test device where
ADB can inspect `app_process` arguments, set `REMOTEAI_ANDROID_CHECK_PROCESSES=1` to check the original
server PIDs and virtual display names after migration and verify cleanup of temporary files, servers
and ADB forwards after shutdown. Account, tray and file opening
services stay inactive.

Set `REMOTEAI_ANDROID_WINDOW_ROUNDS=20` to repeat the native tear-off and merge test with resource
checks. Only the isolated WebView2 test context counts decoder instances, queue depth and released
video frames. The driver samples TCP connections and handle counts for its own test process using
Windows PowerShell. It checks that each merge returns to the initial set of WebViews and one active
decoder in the dashboard. Leaving the page releases that decoder while the other window stays usable.

Inspect `.artifacts/android-tabs/webview2/` for native screenshots and
`.artifacts/android-tabs/screens/` for the three browser-based tab suites. On Windows,
finish the hardware suite before rebuilding its Rust executables, which are locked while in use.

### Computer input checks

For mouse controls, set `REMOTEAI_ANDROID_EMULATOR` to a booted test emulator, then run
`node crates/android-display/scripts/test-gestures.mjs`. The temporary app marks taps and uses
Android's scale detector to resize a disc. The desktop local, remote and Web tests inspect decoded
pixels after each tap, plain scroll and Ctrl+wheel gesture. Add `--tauri` to exercise the native input
gate and verify that a second viewer cannot reuse the first viewer's token. The script removes the test app.

Run `node crates/android-display/scripts/test-gestures.mjs --keymap` on the same isolated emulator
to check middle-click Back, right-click behavior, key recording, key presses and held touches in decoded
video. The suite opens Android Settings as a second app to check isolation and reopens the test app to
check persistence. It covers all three clients with light and dark themes at both font sizes.

On an isolated Android 12+ emulator, run `node crates/android-display/scripts/test-gestures.mjs --ime`.
The local, remote and desktop Web tests switch from a standard field to a virtual reply editor while
another view still reports focus. They verify the original field stays unchanged, a Chinese word and
separate punctuation appear once even with a delayed acknowledgement, and Home moves the next
insertion to the beginning.
Two focused editors in the same view and password fields must still reject edits.

For the screen-off regression, use an isolated Android 13+ emulator with **Stay awake** off, a
15-second screen timeout and the main screen already off. Run
`node crates/android-display/scripts/test-gestures.mjs --screen-off` with the same emulator variable.
The driver checks the power settings and primary display state before and after the run. Each client
waits 20 seconds after its first tap, then verifies scroll, zoom and a second tap in the decoded image.

On an authorized Android 12+ test device, open Google Clock on the world clock tab and leave
the city search empty. Use the builds above. The browser tests use Chromium composition events
and check the decoded search field, backspace, rejected edits, reopening and keyboard restoration
in local, remote and desktop Web sessions. The legacy host cases work without a phone.

```powershell
$env:REMOTEAI_ANDROID_SERIAL = '<test phone serial>'
$env:REMOTEAI_ANDROID_FIRST = 'com.google.android.deskclock'
$env:REMOTEAI_ANDROID_SECOND = 'com.google.android.calculator'
npm run test:android-display -w @codex-switch/desktop -- android-display-input.pw.ts
```

For a real Microsoft Pinyin test, use an idle x64 Windows test desktop with Pinyin already in
Chinese mode. The opt-in test temporarily focuses the isolated dashboard and sends the scan codes
for `beijing` and Space. Leave the keyboard and mouse idle until the test exits. It checks composition
and one committed word in WebView2. In `.artifacts/android-ime/`, compare `windows-composing.png`
and `windows-result.png`. The Android search field should be empty during composition and show
only 北京 after selection, with the on-screen keyboard hidden throughout.
To check the Phone search field on a fresh emulator without contacts or accounts, select its
`emulator-<port>` serial and set `REMOTEAI_ANDROID_FIRST` to `com.google.android.dialer`.
This case produces `dialer-composing.png` and `dialer-result.png` and is disabled for physical phones.

```powershell
$env:REMOTEAI_ANDROID_PINYIN = '1'
try {
  node apps/desktop/scripts/test-android-display-native.mjs '<path-to-codex_switch_lib_tests.exe>'
} finally {
  Remove-Item Env:REMOTEAI_ANDROID_PINYIN
}
```

Refresh Web dependencies using the [parent export tooling](web-submodule.md) after shared changes.
The Web client and shared sources ship from their own repositories. The mobile app and phone Web
Discover list are unchanged.
