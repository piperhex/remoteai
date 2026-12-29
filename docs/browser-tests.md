# Browser tests

Install the Playwright Chromium version pinned by the project. Run from the repository root.

```sh
npx playwright install chromium
node --test scripts/test-browser.test.mjs
```

Use each application's test scripts. When calling a runner directly, pass its configuration.
For example, from `apps/desktop` run the following commands.

```sh
npx playwright test --config scripts/playwright.chat.config.ts
npx vitest run --config scripts/vitest.config.ts
```

## Browser selection

Headless tests use the bundled headless shell. Headed and extension tests use bundled Chromium.
If an executable is missing, repeat the installation. System Chrome and Edge with fresh profiles can
trigger Windows password checks and lock the signed-in account. Leave account-lockout policy intact.

Use `scripts/test-browser.mjs` for all Chromium launches. Its `testBrowserLaunchOptions` and
`testBrowserArguments` preserve existing flags and disable the Windows password probe.
Keep Chromium flags out of WebKit configurations. Review the pinned feature list on Playwright upgrades.

Leave `CHAT_TEST_BROWSER`, `WEBSITE_TEST_BROWSER`, `CSW_NATIVE_TEST_BROWSER` and `PLAYWRIGHT_CHANNEL`
unset for the default browser. The helper validates these overrides and `CSW_CHROME_TEST_BROWSER`.
After changing browser selection on Windows, check Security events 4625 and 4740 after the test exits.

## Native popups

On macOS, build and run the WebKit smoke test from the repository root in a logged-in session.

```sh
out="$(mktemp -d)"
xcrun clang -fobjc-arc -framework AppKit -framework WebKit \
  apps/desktop/scripts/test-browser-native-popups-macos.m -o "$out/browser-popups"
"$out/browser-popups"
```

On Windows, start the desktop Vite server on port 1552 and build the Rust test executable.
Pass its path to `node apps/desktop/scripts/test-browser-native-popups.mjs`.
