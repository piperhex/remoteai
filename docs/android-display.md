# Android secondary display

Use **Discover → Connect a phone** on desktop or desktop Web. Choose a computer with ADB
and [connect an Android 10 or later device](remote-desktop.md#android-display) that supports
secondary displays. Some apps restrict capture or require the primary screen.

## Display controls

1. Open the device's app list and select an app to start it in a tab.
2. Scroll with the mouse wheel, zoom with Ctrl+wheel and go back with middle-click.
3. Use **Key mapping** to assign keys to the selected app's controls.
4. Use the toolbar to switch the selected tab between landscape and portrait, fit or zoom the
   image, save a PNG or adjust playback. Other tabs and the phone screen keep their orientation.
5. Close a tab to release its display. Leaving the page keeps sessions running.
   Close all tabs before disconnecting the phone.

Drag the right edge to change width, the bottom edge to change height or the lower-right corner
to change both. Release to apply the previewed resolution without restarting the app, or press Esc
to cancel. You can also focus an edge and use the arrow keys. Resizing switches the tab to
**Custom resolution**. To follow the window again, choose **More → Display settings → Match window size**.

## Computer input

On Android 12 or later, enable **Use the computer’s input method** in **Display settings**.
Save your work before choosing **Apply and restart**. Only the selected app's display restarts.
Click a text field and compose on the computer. The phone's keyboard settings and clipboard stay unchanged.

Each edit is limited to 4096 UTF-8 bytes and is never retried automatically, even if the reply is slow.
The helper checks the display, window, app and keyboard focus. It leaves text unchanged if more than one
editor could receive it. A separate system search app must belong to the same Settings task on that
display. Use the phone keyboard for passwords or when Android cannot confirm the target.

If an editor resets the cursor, the helper can restore its last position for up to five seconds in
the same unchanged field. A tap or navigation key cancels the correction.

## Dependencies and tests

The desktop host embeds [scrcpy server 5.2](https://github.com/Genymobile/scrcpy/releases/tag/v5.2)
in `crates/android-display`. Keep its [license](../apps/desktop/src-tauri/resources/android-display/scrcpy-LICENSE)
with the app. To rebuild the Java helper, use JDK 17 and set `ANDROID_HOME` to an SDK with platform 36
and Build Tools 36.0.0. Run `node crates/android-display/scripts/build-agent.mjs` after editing the
helper. Add `--check` to verify the packaged DEX against the sources and run host-side tests.

To test computer input, set `REMOTEAI_ANDROID_EMULATOR` to the serial of a disposable Android 12+
emulator and run `node crates/android-display/scripts/test-gestures.mjs --ime`.

For the hardware tests, install [bundled Chromium](browser-tests.md) and use an authorized
test phone with Google Calculator and Clock. These tests interact with both apps. Save your work first.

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

For the Windows WebView2 resize test, connect only the test phone and use the executable path
printed by Cargo. The test checks all three handles and verifies that the primary resolution stays unchanged.

```powershell
npm run build:desktop
cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --locked --test codex_switch_lib_tests --no-run
node apps/desktop/scripts/test-android-display-native.mjs '<path-to-codex_switch_lib_tests.exe>' --resize
```
