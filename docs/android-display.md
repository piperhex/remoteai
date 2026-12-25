# Android secondary display

Open **Discover → Android display** in the existing dashboard. The app list, active canvas,
tabs and connection controls share the main WebView. The desktop client can use this computer or a
connected computer. Desktop Web uses the selected computer. The desktop layout owns this feature.
No extra window, system shortcut, tray item, desktop scrcpy client or installed phone app is needed.

## Connecting a device

1. Install Android SDK Platform Tools on the computer that will host the displays. The host looks for
   `platform-tools/adb` under `ANDROID_HOME`, `ANDROID_SDK_ROOT`, the standard per-user SDK locations
   and finally the executable on `PATH`. Use Android 10 or later with secondary-display support.
2. For USB, enable USB debugging and approve that computer on the unlocked device. For wireless
   debugging, put the phone and host on the same private network. In connection management, choose
   **Pair** and enter the address, port and six-digit code from the pairing dialog on the phone.
   Then use **Connect** with the address and port from the main wireless debugging screen. These ports
   can differ. Pairing codes are sent to adb over stdin and are never stored in the workspace.
3. Select a device. Search by name or package. Click a row to start an app or return to its existing
   tab. Right-click, touch and hold, or open the row menu for orientation, favorites, app information,
   configuration, restart and close. Refresh the catalog after installing or removing apps.
4. Use the toolbar to rotate the selected display, fit or zoom the image, save a PNG, adjust playback,
   or expand the player. **More** contains display settings, statistics and restart. Drag the divider
   or use its arrow keys to resize the sidebar. Double-click restores its initial 264 CSS pixels.
5. Close a tab to release the corresponding display. If you close the selected tab, another live
   app takes its place when available. An interrupted tab remains available for restart. The running
   filter and count include only connected sessions on the selected device.
6. Close all tabs on a wireless device before disconnecting it. Leaving Discover, switching tools and
   hiding the page preserve running apps. Completely exiting the host releases all displays.
   Reopening the process starts a fresh session.

The device determines how many displays and encoders can run concurrently. Some applications prevent
capture, restrict secondary displays, reuse a task on another display or force a particular orientation.
Protected content may appear blank. A transport failure can terminate an Android display. The disconnected
tab stays available for an explicit restart. A restart may discard unsaved state. Remote AI never
force-stops a package, changes the phone volume or enables phone debugging on behalf of a user.

## Session ownership and media

- `crates/android-display` owns a process-wide Rust manager shared by the desktop commands and hosted
  request worker. Launch is serialized and idempotent by ADB serial and package. Each app gets a UUID,
  scrcpy server, random SCID, virtual display, control socket and video socket. A temporary ADB forward
  uses a dynamically assigned port and is removed after the sockets connect. Unique server and helper
  files are removed when the session ends while the phone is reachable.
- A short-lived Android helper loads launchable packages, labels, versions and launcher icons. The host
  caches the catalog and pages the response. The sidebar renders only visible rows plus a small overscan.
  The UI remembers the device, selected session, favorites, recent apps and volume locally. It retrieves
  live sessions from the host. The visible page polls devices every five seconds, one request at a time.
- `shared/android-display` mounts one player for the active tab. The host issues a fresh viewer token on
  attachment. Every media read and input batch carries the session ID, token and monotonically increasing
  sequence number. A new attachment invalidates its predecessor and releases held keys and touch input.
  A late detach only affects its own token. A lost viewer expires after eight seconds, checked every two
  seconds. Expiration stops audio and input while keeping the app and display.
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
  dimensions and timestamp. Packets may span reads. Local Tauri uses a binary response. Remote requests
  use the existing authenticated GUI channel with base64 batches and the `androidDisplayV1` capability.
  An older remote host prompts for an update. It cannot silently redirect operations to a local device.
- The viewer needs WebCodecs in a secure context. It prefers H.264 Annex B with the stream's actual
  SPS profile and can select VP8 when H.264 decoding is unavailable. The player preserves aspect ratio,
  centers the canvas and scales input to the decoded frame. Browser fullscreen expands only that panel.
  WebViews that reject fullscreen use a fixed in-page panel. Zoom scrolls only inside the video area.
- Default launch uses 720 × 1280, 300 DPI, up to 60 FPS and 6 Mbps. The flex display protocol supports
  live width and height changes. Automatic sizing aligns dimensions to eight pixels and preserves
  orientation. Changing DPI, frame-rate cap or bitrate explicitly restarts only the selected session.
  A static image can legitimately report zero FPS.
- Android Home, Recents and device volume keys can affect other displays and are disabled. Back, mouse,
  wheel and keyboard actions go through the selected display's control channel. Keyboard mapping depends
  on the Android key map. The host never uses clipboard synchronization to inject text.
- On Android 13 and later, a separate playback helper requests only media and game playback from the
  selected package's unique application UID. Capture is scoped to the UID, which can include another
  activity of the same package. Shared or system UIDs are ineligible. Firmware or application policies
  can prevent audio. Failure leaves video usable, with no device-wide capture fallback. Allowed playback
  is stereo 48 kHz signed 16-bit PCM. The viewer controls its own gain.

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
without `--check` after changing the Java code.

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

The connection-management suite covers missing platform tools, USB authorization, offline devices
and wireless pairing with a simulated host. It never starts ADB. Initialize the Web submodule,
install its dependencies and use [bundled Chromium](browser-tests.md).

```powershell
npm run test:android-display -w @codex-switch/desktop -- android-display-devices.pw.ts
```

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
```

Set `REMOTEAI_ANDROID_VP8=1` to test VP8 in the Rust hardware test. The Playwright suite runs the
dashboard with an IPC fixture and the Rust test host, plus the remote dashboard and desktop Web with a
local encrypted relay fixture. It exercises actual phone video and sends mixed touch and keyboard
input only to Google Calculator. It also simulates one interrupted tab in the test host's state
response, leaving the ADB connection intact. Set `REMOTEAI_ANDROID_CATALOG_ONLY=1` for a catalog-only
run without launching apps. Keep both package variables set and use a searchable installed app such as
`com.google.android.deskclock` for the first one. Screenshots are written under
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

The isolated test profile uses the configured main window and a loopback preview of the production bundle.
It verifies native input and video, switches all four interface languages, reloads the WebView with enlarged
text and exits with two running tabs through the application's shutdown worker. Account, tray and file
opening services stay inactive. Inspect `.artifacts/android-display/webview2/` for screenshots. On Windows,
finish the hardware suite before rebuilding its Rust executables, which are locked while in use.

Refresh Web dependencies using the [parent export tooling](web-submodule.md) after shared changes.
The Web client and shared sources ship from their own repositories. The mobile app and phone Web
Discover list are unchanged.
