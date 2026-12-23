# Antigravity accounts

Choose **Add / update account → Antigravity** and authorize the account in your browser.
Copy the entire return URL from the address bar, paste it into the same Remote AI dialog, then select
**Verify and save**. The URL contains a single-use authorization code. Keep it out of screenshots and logs.

On the same computer, a temporary page at `http://127.0.0.1:<port>/callback` shows the keyboard shortcuts
in the app's language and follows the browser's color scheme. Copy the address before refreshing or closing
the tab. The page is served only once. If you decline access, return to Remote AI and select **Sign in again**.

If you use a browser on a different computer or Remote AI cannot open a local port, you may see a connection
error instead. You can still copy the complete address, including the query string, without reloading.
If ten minutes have passed, start a new authorization.

Web account management stores the authorization on the selected connected computer. Remote Agent Hub also
offers account management from its account menu.

Select the resulting **Antigravity** entry in Agent Hub for Codex, Claude or Gemini CLI. The engines use
the same managed account through the local proxy. Available model IDs come from Antigravity; selecting
Codex does not grant access to OpenAI models. Reauthorizing an entry requires the same Google identity.
Deleting it removes this computer's stored authorization; sessions using it must select another account.

## Implementation

- Rust owns authorization, token exchange, refresh, project discovery, model discovery and storage in
  `apps/desktop/src-tauri/src/antigravity_accounts`. Commands run on blocking workers, outside the UI thread.
- Authorization uses random state and PKCE S256, expires after ten minutes, and consumes the verifier once.
  The login session pins one redirect URI for authorization, callback validation and token exchange.
  The loopback page only displays instructions. It never exchanges a code or saves an account.
  The original `http://localhost:8085/callback` manual flow remains available if binding fails.
  Callback validation checks the exact origin and path, a single matching state and either one code or one error.
  A matching OAuth error cancels the session. A successful callback leaves the verifier for manual submission.
  Both pages end the listener and disable connection reuse. Invalid requests leave the listener running.
- OAuth tokens are AES-GCM encrypted with a master key in the OS credential store and the account ID as AAD.
  Account list responses contain metadata only. Virtual Providers keep tokens out of Provider sync/export.
- The proxy refreshes expiring tokens and retries a rejected access token once. It forwards Google bearer
  authentication independently of incoming CLI headers. Responses and Messages adapters preserve streaming,
  tools, usage and thought signatures through the existing Gemini bridge.
- Shared React components supply local, remote and Web interfaces. The four released client languages
  and the browser page translations come from `@remoteai/i18n`.

The protocol was independently implemented in Rust using the
[Sub2API Antigravity OAuth implementation](https://github.com/Wei-Shaw/sub2api/tree/c6167a25/backend/internal/pkg/antigravity)
as a reference. Remote AI loads the installed-app OAuth client configuration at startup and again
when starting authorization. Each login keeps the same configuration through token exchange.

## Verification

Run these checks from the parent checkout.

```powershell
$manifest = 'apps/desktop/src-tauri/Cargo.toml'
cargo test --locked --manifest-path $manifest --test codex_switch_lib_tests antigravity -- --test-threads=1
cargo clippy --locked --manifest-path $manifest --lib --test codex_switch_lib_tests -- -D warnings
npm run check:i18n
npm run check:boundaries
npm run build --workspace apps/desktop
```

Run the browser suite from `apps/desktop`.

```powershell
node ../../scripts/test-playwright.mjs --config scripts/playwright.antigravity.config.ts
```

The browser suite uses bundled Chromium and real application components with mocked account transports.
It covers default typography and narrow windows with enlarged fonts, login and cancellation, invalid state,
account management, all three CLI selectors, and UI activity during delayed account selection.
The Rust tests exercise PKCE, successful and declined callbacks, connection reuse, localized pages, expiration,
credential encryption, refresh token retention, identity checks and local HTTP generation fixtures.
They use test data for Google authorization and do not make requests against a live Antigravity subscription.
