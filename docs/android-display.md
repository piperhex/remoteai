# Android secondary display

Use **Discover → Android display** on desktop or desktop Web. Choose a computer with ADB
and [connect an Android 10 or later device](remote-desktop.md#android-display) that supports
secondary displays. Some apps restrict capture or require the primary screen.

## Display controls

1. Open the device's app list and select an app to start it in a tab.
2. Scroll with the mouse wheel, zoom with Ctrl+wheel and go back with middle-click.
3. Use **Key mapping** to assign keys to the selected app's controls.
4. Choose **Switch to landscape** or **Switch to portrait** in the toolbar to resize just the selected
   Android display. The other tabs and phone screen keep their own orientation. You can also change
   direction under **More → Display settings** and preview the width and height before applying.
   Use the toolbar to fit or zoom the image, save a PNG, adjust playback or expand the player.
5. Close a tab to release its display. Leaving the page keeps sessions running.
   Close all tabs before disconnecting the phone.

## Computer input

On Android 12 or later, open **Display settings → Use the computer’s input method**. Save your
work before restarting the display. Click a supported text field and compose on the computer.
Each edit is limited to 4096 UTF-8 bytes. The host never retries an edit automatically. If the target
is ambiguous, the text stays unchanged. Switch back to the phone keyboard for passwords or unsupported
fields. The phone's keyboard settings and clipboard stay unchanged.

## Dependencies and tests

The desktop host embeds [scrcpy server 5.2](https://github.com/Genymobile/scrcpy/releases/tag/v5.2)
in `crates/android-display`. Keep its [license](../apps/desktop/src-tauri/resources/android-display/scrcpy-LICENSE)
with the app. To rebuild the Java helper, use JDK 17 and set `ANDROID_HOME` to an SDK with platform 36
and Build Tools 36.0.0. Run `node crates/android-display/scripts/build-agent.mjs` after editing the
helper. Add `--check` to verify the packaged DEX against the sources and run host-side tests.

To test computer input, set `REMOTEAI_ANDROID_EMULATOR` to the serial of a disposable Android 12+
emulator and run `node crates/android-display/scripts/test-gestures.mjs --ime`. If an editor resets
the cursor, the helper can restore its last position for up to five seconds in the same unchanged
field. A tap or navigation key cancels the correction.

For the hardware tests, install [bundled Chromium](browser-tests.md) and use an authorized
test phone with Google Calculator and Clock. These tests interact with both apps. Save your work first.

```powershell
$env:REMOTEAI_ANDROID_SERIAL = '<test phone serial>'
$env:REMOTEAI_ANDROID_FIRST = 'com.google.android.calculator'
$env:REMOTEAI_ANDROID_SECOND = 'com.google.android.deskclock'
cargo test --locked --manifest-path crates/android-display/Cargo.toml --test physical -- --ignored --nocapture
cargo build --locked --manifest-path crates/android-display/Cargo.toml --example test-host
npm run test:android-display -w @codex-switch/desktop -- android-display.pw.ts
npm run test:android-display -w @codex-switch/desktop -- android-display-tabs.pw.ts android-display-recovery.pw.ts
```
