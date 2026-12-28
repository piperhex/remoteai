# Browser tests

See [test validation and ownership](test-validation.md) for canonical suite entry
points, focused filename filters, and the commit/PR/release validation split.

Install the browsers matching the repository's Playwright version from the repository root:

```sh
npx playwright install chromium
```

Build and browser-test configurations live in each application's `scripts/` directory. Prefer its
`npm run dev`, `npm run build`, `npm test` and `npm run test:e2e` commands where available. When invoking
a runner directly, pass the configuration explicitly, for example from `apps/desktop`:

```powershell
npx playwright test --config scripts/playwright.chat.config.ts
npx vitest run --config scripts/vitest.config.ts
```

Desktop, web, website, and native-test browser fixtures default to Playwright's bundled Chromium.
Headless runs without a `channel` use the bundled headless shell. Headed and extension tests use
the bundled full browser. Missing browser binaries are an installation error; do not fall back
to a system browser. WebKit projects and tests attached to Android Chrome keep their own browsers.

## LAN HTTP compatibility

After building desktop and Web (`npm run build:desktop` and `npm run check:web`), run
`npm run test:lan-http -w @codex-switch/desktop`. The production-build smoke test covers
desktop preview, the desktop HTTP listener's authentication screen, and standalone Web.
It compares loopback with a non-loopback HTTP origin and verifies UUIDs, TOTP and saved
port mappings with the actual browser API restrictions. It does not enable insecure
origins as secure or install a crypto polyfill. Screenshots and capability results are
written to `.codex-tmp/lan-http/`.

## Local files in the address bar

From `apps/desktop` on Windows, run
`node scripts/test-browser-file-address-native.mjs <path-to-codex_switch_lib_tests.exe>`.
The script starts Vite on loopback port 1489 and opens the file preview test window. It pastes
sample PDF and Markdown paths in the main browser and sidebar in both local and remote modes,
then verifies reload, back, forward, missing files and invalid paths. Screenshots go to
`.codex-tmp/browser-file-address/` at the repository root.

From `apps/web`, run `npm run test:browser -- --config scripts/playwright.browser-address.config.ts`
to check desktop and phone layouts, including matching and mismatched file selections.

## Desktop file associations and default browser

Run `npm run test:desktop-open -w @codex-switch/desktop` with the Web checkout available.
The suite covers local and remote desktop sessions, the Web menu, startup requests, repeated
opens, unreadable documents and default-browser settings. It simulates the system selection.
PDF launches open a local browser tab on the viewing computer in both desktop modes. Web
uses the same reader after the user selects the matching local file in the browser. All three
checks open a second PDF and verify the page number and scroll position on return.

On Windows, run `node --test scripts/installer-associations.test.mjs` from the repository root.
The installer tests use NSIS and WiX 3 from Tauri's cache. For other installations, set
`REMOTEAI_TEST_NSIS` to the compiler executable and `REMOTEAI_TEST_WIX` to its WiX tools directory.
NSIS writes to an isolated test key. The MSI check reads the registry table without installing.

For a live WebView2 check, build the desktop frontend and the Rust test target, then run
`node scripts/test-desktop-open-native.mjs <path-to-codex_switch_lib_tests.exe>` from
`apps/desktop`. The script serves `dist` by default and accepts a different build output
directory as a second argument. It opens Markdown on startup, forwards XMind, RMind, XLSX,
two PDFs and a local HTTP test page to the same instance, and checks the system's browser status.
It checks that switching tabs preserves the PDF page and leaves all six original files
and the user's default applications unchanged.
Both UI suites write screenshots to `.codex-tmp/desktop-open/`.

## Windows account lockouts

Repeated system Edge launches with fresh profiles produced local Windows logon failures (Security
event 4625, substatus `0xc000006a`) and locked the signed-in account (event 4740). One triggering
process was traced directly to a Playwright SSH test. Bundled Chromium 153's full-browser mode
also reproduced a failure; switching away from Edge alone is insufficient. This resembles the Chromium Windows
password-status regression tracked in [Chromium issue 562403601](https://issues.chromium.org/issues/562403601).
Do not disable Windows account-lockout protection or reset the user's password to work around it.

Use `testBrowserChannel` from `scripts/test-browser.mjs` for environment-based channel overrides.
It rejects system Chrome/Edge channels on Windows before a browser is started. Leave these
variables unset to use the bundled headless shell; `chromium` selects the bundled full browser:

- `CHAT_TEST_BROWSER`: desktop and web tests, including the browser serving native chat fixtures.
- `WEBSITE_TEST_BROWSER`: website tests.
- `CSW_NATIVE_TEST_BROWSER`: native remote-desktop stream tests.
- `PLAYWRIGHT_CHANNEL`: pet renderer tests.

Extension tests use `testBrowserExecutable` for `CSW_CHROME_TEST_BROWSER`. On Windows, only the
bundled Chromium executable is accepted. Other platforms retain explicit system-browser overrides.
These checks do not change browser preferences, installed system browsers, or Windows policy.

All Chromium Playwright configurations use `testBrowserLaunchOptions`. On Windows it disables
`AutofillAiWalletPrivatePasses`, the password-probe workaround reported in
[Microsoft's issue tracker](https://github.com/MicrosoftEdge/WebView2Feedback/issues/5722).
Raw extension-test launches use `testBrowserArguments` for the same workaround. WebKit projects
must not inherit these Chromium arguments.

The launch helper preserves Playwright 1.63.0's entire default disabled-feature list, merges
caller flags (including WebRTC flags), and replaces only that exact default feature argument.
It stops before launching if Playwright changes version or all default arguments are discarded.
When upgrading Playwright, review its default flags and repeat Windows authentication-log checks
before updating the recorded version and feature list. Do not bypass the guard to make a test run.

Validate the override guards with:

```sh
node --test scripts/test-browser.test.mjs
```

After changing browser selection on Windows, check Security events 4625 and 4740 around an actual
test run and correlate process IDs when other tasks are running. Allow at least 30 seconds after
browser shutdown for Security events to become visible. A passing page assertion alone
does not show that the browser avoided Windows authentication attempts. An already-running test
process retains its loaded configuration; the new selection takes effect on its next invocation.
