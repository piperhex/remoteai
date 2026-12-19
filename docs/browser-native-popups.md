# Native browser popups on Windows and macOS

Browser settings, extensions, bookmark menus and address suggestions appear above the live page.
Desktop local and remote navigation, including the conversation browser sidebar, share the same
components. Web keeps ordinary DOM portals. Unsupported desktop platforms and native initialization
failures retain the existing preview fallback.
Unrelated application dialogs outside the browser provider still use the existing native-surface policy.

The trusted main renderer requests a random opening ticket for the browser's current window. The main
window and each detached tab window open their own same-origin `about:blank` popup.
React portals preserve the owner's contexts, callbacks and stores. The popup has no injected Tauri
bridge and needs no additional capability label.
Native commands accept only the main renderer. Popup navigation and nested windows are restricted.

On macOS, a `WKUIDelegate` intercepts one matching main-frame request and forwards unrelated
requests to Wry. A transparent sibling `WKWebView` uses the supplied WebKit configuration with a
fresh user content controller. A detached tab window also gets its own controller. WebKit can send
the native request as `about:blank%23browser-tabs-<uuid>`. Wry starts that window at `about:blank`
so WebKit can complete the original same-origin navigation once.

Tauri's main window extends its content view behind the title bar.
The page, extension panel and popup use the window's `contentLayoutRect` in AppKit points so their
origin matches the WebKit viewport. This keeps the bookmarks clickable and the page flush with
the bottom of the window, including on Retina displays and in windows without a title bar.
WebKit can resize the popup first. The owner forwards its resize event so menus remeasure the
toolbar after it moves.
Only the menu regions intercept input. A window-scoped event monitor dismisses menus when the native
page receives a click or Escape. Attaching or moving a page restores the order of visible siblings.
The assistant panel also restores that order when it finishes loading under an open menu.
Both the live panel and its Web stream stay active while the toolbar menus are open.
The toolbar also needs an explicit stacking order for inline menus in WebKit. Resetting a blurred
address selection must leave focus outside the field so history does not reopen over the bookmarks.

On Windows, `NewWindowRequested` attaches a controller created from the owner's WebView2 environment
to an owned Win32 popup. This preserves the opener relationship.
The HWND is owned by the application and is never globally topmost. Its input region is the union of
visible popup rectangles, including shadows. Other pixels continue delivering input to the page.
`WS_EX_NOREDIRECTIONBITMAP` preserves transparent composition through move/resize. Showing the window
does not activate it. Explicit focus into a popup is handed to WebView2 after its region is placed.
Password suggestions do not take focus merely because a form field becomes active. Closing the last
popup returns native keyboard focus to the previous control in the owner window.

Clipping regions use untransformed layout bounds. Ant Design's opening animation briefly scales a
menu to zero and then grows it without DOM mutations on every frame. Using transformed bounds here
clips icons and menu edges until the animation finishes. Offscreen alignment preparation is excluded;
the full menu region stays available throughout the opening and closing animations.

Stylesheets, theme attributes and font variables are mirrored into the portal document. Its element
factories create nodes in React's realm before DOM adoption, preserving the `instanceof` assumptions
in React and rc-trigger. Keep this compatibility behavior scoped to this trusted document.
Native objects stay on the UI thread. Async commands await UI callbacks without blocking it.
Page navigation, owner destruction and failed initialization dispose the popup and its listeners.

## Verification

### macOS

Run the WebKit smoke test in a logged-in session from the repository root.

```sh
out="$(mktemp -d)"
xcrun clang -fobjc-arc -framework AppKit -framework WebKit \
  apps/desktop/scripts/test-browser-native-popups-macos.m -o "$out/browser-popups"
"$out/browser-popups"
```

The test uses a nonpersistent data store in titled and borderless windows. It checks ticket handling,
script isolation, title bar offsets, bookmark and menu hit testing, ordering when a page attaches,
and dismissal. In the desktop app, check that a history match can be clicked over both the
bookmark bar and a loaded page. Use an animated page with a draft to verify that settings and
extensions leave rendering and input intact. Check the bookmark bar switch, Escape after keyboard
preview, and clicks outside the menu in both local and remote mode. Resize the window with a menu
open. Drag the tab into a separate window, repeat the menu checks there and return to the main window.
Open settings while the assistant is still loading. Once it appears, hide and restore the bookmark
bar from the open menu. Check that the assistant keeps its draft and continues updating.

### Windows

Start desktop Vite on port 1552, then compile the ignored native fixture.

```powershell
$env:CARGO_PROFILE_DEV_DEBUG = '0'
$env:CARGO_PROFILE_TEST_DEBUG = '0'
cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --test codex_switch_lib_tests --no-run
node apps/desktop/scripts/test-browser-native-popups.mjs <path-to-codex_switch_lib_tests.exe>
```

The runner uses an isolated test profile, a local animated page on port 18316, and test-only credentials.
It applies `scripts/test-browser.mjs` arguments, uses CDP ports 9343/9344 and closes its own process/server.
`--keep-open` retains the fixture for window-level inspection. The previous
`test-browser-overlays-native.mjs` entry point delegates to this runner.

Checks cover local/remote, light 14 px/wide and dark 20 px/narrow, nested settings, extensions, history inputs,
bookmark editing/right-click/long-press, address navigation and password typing/fill/Escape/keyboard
selection. They assert advancing animation frames, visible page state, unchanged page identity and
preserved input while menus are open. These checks cover both the page and the built-in assistant.
Conversation browser settings and bookmarks are checked too.
The detached-tab checks drag a live page into its own window, open settings and its submenu, dismiss
them from the page, then close the detached window and reopen settings in the main window. Their
screenshots capture the composed Windows desktop cropped to the detached window's client area.
Screenshots go to `.codex-tmp/browser-native-popups/`.

The runner also samples the real Win32 region during each settings-menu opening using
`browser-popup-region-probe.ps1`. It checks that every visible sample covers the final menu bounds
and that an opening does not hide/reappear. The probe opts into per-monitor DPI coordinates so its
native measurements can be compared with CSS coordinates scaled by the popup's device pixel ratio.

Also verify actual OS keyboard focus, window movement and resizing using the running fixture.
A CDP key directed at a popup can pass even when Windows still sends real keyboard input to the page.
Capture the desktop composition cropped to the fixture's window bounds: a window-only capture can
omit owned popups. Do not combine separately rendered images as evidence of native composition.

Run the popup/overlay/input Vitest tests, Rust tests/formatting, desktop production build, shared
boundary and i18n checks. Export shared dependencies and run Web checks and browser bookmark tests.
