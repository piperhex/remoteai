# Built-in browser downloads

Windows WebView2 downloads use the existing download manager in desktop local and remote modes.
HTTP downloads, including `blob:http` URLs, wait for the user to choose **Keep** for that individual
file. Removing a pending record cancels it. Other downloads start automatically. The browser engine
owns the transfer, so blob URLs are not fetched again through a separate HTTP client.

Progress, speed, pause/resume and completion are reflected in the download manager. Completed files
offer Open and Reveal. Files are stored under the system Downloads directory in
`Remote AI/<download-id>/<filename>` to avoid overwriting files with the same name. Completed-file
records survive application restarts. Unfinished transfers cannot resume after the browser process exits.

## Copy a download link

On desktop, open the file's **⋮** menu and choose **Copy link**. On mobile, tap **Copy link** beside
the download status. In a hosted session the link goes to the clipboard on the device viewing the page.
Copying leaves confirmation, pause and retry state unchanged. If the clipboard is unavailable, the
download stays in place and you can try again.

The action appears for downloads with an original HTTP or HTTPS address, including website PDFs saved
from the viewer. It preserves query parameters and their encoding, and drops the page fragment.
A signed link can grant access to the file, expire or require a sign-in on another device.
Generated files, local paths and older records without a source URL have no link to copy.

Windows keeps browser download links protected for the current user and publishes only availability
in progress events. Native uses device secure storage for completed links. If that storage is unavailable,
the link remains available for the current session. Removing a download record also removes its saved link.
Windows and Native omit links from private browsing sessions.

## Web browser limits

The regular Web client's external iframe downloads remain controlled by the user's host browser.
Web application JavaScript cannot approve the host browser's insecure downloads or observe their
OS download progress. Existing application-managed Web downloads continue to use the shared manager.
The native browser integration in this change is Windows-specific.

## Verification

Run the desktop download unit tests with the repository Vitest configuration, Rust provider-browser
tests and formatting, the desktop production build, i18n and boundary checks, and Web download tests.
The real WebView2 fixture covers local/remote modes, light/default and dark/enlarged typography,
insecure blob confirmation, saved bytes, HTTP progress and pause/resume, clipboard contents, link removal,
ordinary downloads and discard. The fixture writes a local test URL to the clipboard and saves sample
files under the system Downloads directory, even when the test removes their entries from the list.

Start Vite using `apps/desktop/scripts/vite.website-tabs.config.ts` on port 1552, then compile the fixture:

```powershell
cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --test codex_switch_lib_tests --no-run
node apps/desktop/scripts/test-browser-downloads.mjs <compiled-test-executable>
node --experimental-strip-types apps/desktop/scripts/test-browser-downloads.mjs <compiled-test-executable> --pdf
```

The runner uses its own app identity, a LAN HTTP server on port 18329 and CDP ports 9371/9372.
It closes its native process and server after each run. Its CDP connections preserve the native download
delegate with `noDefaults: true`. Playwright's default download override would bypass WebView2 events.
Screenshots and diagnostics are written to `.codex-tmp/browser-downloads/`.
