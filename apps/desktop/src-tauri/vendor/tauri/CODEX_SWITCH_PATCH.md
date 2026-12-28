# Browser content without the Tauri bridge

Source: unmodified crates.io `tauri` 2.11.4 archive, SHA-256
`766b7bd007abce1210b89d3b9cb36c09d0e4b258f52a77e1ca0874e86efae338`.
Original Apache-2.0 and MIT licenses are retained. The application's locked
framework version is unchanged.

Tauri 2.11.4 unconditionally prepends its bridge and plugin initialization scripts
to every webview, including external browser pages. Its ACL correctly rejects
application commands from those origins, but the native-looking globals mislead
hosted applications and unnecessarily expose the bridge to untrusted content.

This narrow patch adds `disable_tauri_bridge()` to WebviewBuilder and
WebviewWindowBuilder. It defaults to the upstream behavior. When opted out, a
view retains caller-provided initialization scripts but receives none of Tauri's
or plugins' automatic scripts, no IPC message handler and no IPC scheme handler.
The policy belongs to the view, so it survives HTTP redirects and later navigation.
No remote capability is added and command authorization is unchanged.

Remote AI opts out its browser tabs, website previews, extension panels and extension popups.
Trusted application windows retain their existing bridge. Browser-specific
password, zoom and link handling remain explicit caller scripts.

Browser bridge changes are limited to `src/webview/mod.rs`, `src/webview/webview_window.rs`
and `src/manager/webview.rs`. Trailing whitespace in the bundled iOS `Logger.swift`
is normalized for the repository's commit check; its code is unchanged. Keep this patch
until an upstream per-webview opt-out provides equivalent behavior and passes
`tests/browser_bridge_isolation.rs`, the real-WebView isolation regression.
Do not implement this by deleting globals after page scripts run or by granting
remote content application capabilities.

## Selectable application data directory

On desktop, an optional managed `path::AppDataDirectory` redirects the application
data directory and any platform directory that shares that same physical default.
The process chooses the location before plugins and windows initialize. Apps
without the managed state use upstream paths.

## macOS native view lifetime

`tauri-runtime-wry` 2.11.4 passes three owned pointers to each `with_webview` callback
using `Retained::into_raw`. Its raw handle has no destructor. Leaving those references
outstanding keeps a detached WKWebView playing after its tab closes, even after a single
layout update. The macOS `PlatformWebview` destructor balances each transfer once.
Callers borrow the pointers for the duration of the callback.

Keep the runtime pinned until its `WithWebview` dispatch and handle ownership are
reviewed together. Remove this destructor if the runtime lends pointers or releases
them itself. Recheck tab destruction and playback on macOS when updating the runtime.
