# Antigravity accounts

Choose **Add / update account → Antigravity** and authorize the account in your browser.
Copy the entire return URL from the address bar, paste it into the same Remote AI dialog, then select
**Verify and save**. The URL contains a single-use authorization code. Keep it out of screenshots and logs.

On the same computer, a temporary page at `http://127.0.0.1:<port>/callback` shows the keyboard shortcuts.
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
  Callback validation checks the exact origin and path and rejects duplicate state or code fields.
- OAuth tokens are AES-GCM encrypted with a master key in the OS credential store and the account ID as AAD.
  Account list responses contain metadata only. Virtual Providers keep tokens out of Provider sync/export.
- The proxy refreshes expiring tokens and retries a rejected access token once. It forwards Google bearer
  authentication independently of incoming CLI headers. Responses and Messages adapters preserve streaming,
  tools, usage and thought signatures through the existing Gemini bridge.
- Shared React components supply local, remote and Web interfaces. The four released client languages are
  provided by `@remoteai/i18n` version 0.1.59.

The protocol was independently implemented in Rust using the
[Sub2API Antigravity OAuth implementation](https://github.com/Wei-Shaw/sub2api/tree/c6167a25/backend/internal/pkg/antigravity)
as a reference. The reference uses an installed-app OAuth client; its public client material is not an
account credential. `ANTIGRAVITY_OAUTH_CLIENT_SECRET` can override the bundled public client material.

## Verification

From the parent checkout:

```powershell
cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --lib antigravity -- --test-threads=1
cargo clippy --manifest-path apps/desktop/src-tauri/Cargo.toml --lib -- -D warnings
npm run check:i18n
npm run check:boundaries
npm run build --workspace apps/desktop
```

From `apps/desktop`:

```powershell
npx playwright test --config scripts/playwright.antigravity.config.ts
```

The browser suite uses bundled Chromium and real application components with mocked account transports.
It covers default typography and narrow windows with enlarged fonts, login and cancellation, invalid state,
account management, all three CLI selectors, and UI activity during delayed account selection.
The Rust tests exercise PKCE, callback validation, expiration, credential encryption, refresh token retention,
identity checks and local HTTP generation fixtures. These tests do not authorize a real Google account or
claim successful inference against a live Antigravity subscription.
