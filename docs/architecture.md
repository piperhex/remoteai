# Architecture and Data Flow

```mermaid
flowchart LR
    Admin["Admin UI"] --> Cloud["Go backend"]
    Remote["Remote clients"] <-->|Sign-in| Cloud
    Remote <-->|Session| Host["Rust host"]
    Desktop["Desktop UI"] <-->|Tauri| Host
    Hosted["Hosted Web"] <-->|HTTP and WebSocket| Host
    Host <-->|Sync| Cloud
    Cloud --> Database["PostgreSQL and Redis"]
    Host --> Store["Local files and SQLite"]
    Host --> Proxy["Model proxy"]
    Codex["External Codex"] --> Proxy
    Proxy --> APIs["Model providers"]
```

Desktop React components call typed adapters in `apps/desktop/src/api/`. The host validates requests,
runs project commands and handles file access and permissions. The [hosted interface](hosted-web.md)
connects directly to that host. The standalone Web and [mobile clients](mobile-chat.md) sign in
to the backend to find an online computer.

The Go backend manages accounts, devices and file directories. New HTTP resources start at
`/api/v1/`. Preserve published routes while clients migrate. See [development](development.md)
for repository boundaries and build commands.

## Client updates

Clients subscribe to the data needed by the active view. The host sends an initial snapshot and
subsequent changes. For large items such as workbooks, a change notification triggers a fresh read.
Closing a view releases its subscriptions. A reconnect restores the current state.
If a server lacks subscriptions, compatible views load once and allow manual refresh.
See [client updates](client-updates.md) for connection paths, authorization and event topics.

The desktop host collects usage for the selected accounts and providers. When it emits
`token-usage-updated` or `accounts-changed`, the dashboard refreshes the active range.
Live proxy views subscribe to session and request summaries and load bodies only on demand.

## Accounts and local proxy

Rust stores imported accounts in the application data directory under `accounts/` and provider
settings under `providers/`. The UI receives summaries. Switching accounts writes the selected
credentials to `$CODEX_HOME/auth.json`. Back up that directory before switching or testing an import.

External Codex clients use the local proxy at `127.0.0.1:15722` to access third-party models.
The proxy routes requests and records usage. Its API keys are separate from credentials for the
hosted web interface. See [model configuration](provider-model-catalog.md),
[connection settings and stream diagnostics](proxy-websockets.md).

## Local data

| Location in the application data directory | Contents |
| --- | --- |
| `state.json`, `settings.json` | Selected accounts and user preferences |
| `cloud-auth.json` | Cloud session |
| `token-usage.sqlite3`, `account-quota-history.sqlite3` | Token totals and quota observations |
| `proxy-history/` | Request history and attachments |
| `logs/` | Diagnostics |

Storage cleanup in Settings shows a preview before deletion. Proxy history is a separate option.
Desktop cleanup affects the local computer, hosted access affects the serving computer, and the
standalone Web app can clear its own browser storage.

## Files and sync

Folders, titles, versions and deletion markers synchronize through the account service.
Moving a file preserves its revision. A signed-out collection is separate from the account library.

- Notes, drawings and workbooks keep their contents on devices. Desktop and Web use IndexedDB
  and Native uses SQLite. To load a missing version, keep a device with that version online.
  The receiving device checks the transfer before storing a local copy. Clearing the last copy
  can permanently remove the content.
- Notes and [drawing boards](../packages/excalidraw/README.md) support transfers up to 16 MiB each.
  Larger edits stay local. Export a backup before accepting a conflicting change or clearing storage.
- Mind maps synchronize by file revision through `/api/v1/mind-maps`. Older servers support only
  the original map via `/sync/mind-map`. Use `.rmind` for complete exports with attachments, or
  `.xmind` to exchange compatible sheets with other editors.

## Credentials and backups

- Protect local account, provider and session files with operating system permissions.
  A `.cs` backup contains restorable credentials. Keep it and diagnostics out of version control.
- Enabling credential sync sends full account credentials and provider API keys to the configured
  backend. Use HTTPS and a trusted server. Restrict access to its datastore, backups and admin UI.
- Mobile keeps cloud credentials in Expo SecureStore and short-lived Codex access tokens in memory.
  Treat both as sensitive. Review [cloud session recovery](cloud-session-recovery.md) before sign-in changes.
- Never log authorization headers, prompts or complete successful model responses. Inspect exported
  diagnostics for private information before sharing them.
