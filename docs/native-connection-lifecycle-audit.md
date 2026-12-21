# Native desktop connection lifecycle audit

Date: 2026-11-30. Scope: desktop PC remote chat, including its independent file relay
and the native transports available at the time. The standalone TCP candidate sockets described
below have since been removed. See [current connection paths](p2p-transports.md) for WebRTC and
EasyTier behavior. This audit covered a limited set of devices.

## Confirmed defects and changes

The native chat/file registry previously enforced its 64-connection limit using the
number of registered client IDs. Closing an ID removed it immediately; replacing an
ID canceled its old worker. Neither operation waited for a blocking WebSocket dial
to return. Repeated close/open or replacement could therefore admit more than 64
live OS workers and dialing sockets while the registry remained small or empty.

`remote_chat/client.rs` now reserves a semaphore permit before spawning either kind
of worker. The worker holds it through dial, runtime, and registry cleanup. Closing
or replacing an ID cannot return that permit early. Admission remains immediate and
bounded at 64; it does not add a waiting queue or increase an existing limit. Worker
spawn failure removes only its own registry generation. An old worker still cannot
remove a newer handle with the same ID.

Chat and file workers check cancellation and current account/server/device ownership
before dialing and after the handshake. The file worker previously lacked the
post-handshake ownership check, allowing an old file ticket to be sent after an
account change during dial. The regression fixture changes the owner in the server's
handshake callback and verifies that no file authentication message arrives.

No frontend, wire protocol, authentication, encryption, retry policy, or hosted
transport capabilities changed. The previous bounded hosted polling and native-only
multipath capability negotiation remain in place.

## Ownership and expected retention

| Resource | Owner, limit, and cleanup | Assessment |
| --- | --- | --- |
| Remote GUI workspaces | One retained workspace per visited device, collection keyed by cloud identity; controller start/stop follows mount/unmount | Switching to local or hiding a workspace intentionally retains its connection. It is not a close operation. |
| Native GUI socket | Tauri invoke/Channel; frontend serializes lifecycle operations; Rust permits 64 live chat/file workers | Fixed admission accounting during canceled or replaced blocking dials. Only the main WebView may use these native GUI commands. |
| Command and IPC event delivery | Bounded command channel (128), existing acknowledged event/bulk backpressure | Existing backpressure and recovery tests retained. A full queue is distinct from a socket leak. |
| Sync/download connection | Lazy cached connection and account-scoped reset; independent file relay when negotiated | Closing a dialog does not imply closing the shared connection. Account reset releases the cache. |
| Native RTC | 24 peers, 8 channels per peer, 128 queued events, 4 MiB binary queue bound | Close removes the owner-checked entry, closes transports, wakes poll, and releases capacity. IPC polling is not HTTP polling. |
| RTC reaper | Checks every 30 seconds; idle expiry at 90 seconds | An already-closed entry's sleeping reaper can remain until its next check. It retains registry state, not the removed peer. |
| TCP candidate paths (retired) | Each group allowed 16 sockets with an 8-second dial timeout. | Cancellation and generation changes released pending sockets. |
| Native traversal | 8 registered connections; engine cancellation and drop cleanup; frontend closes late returned handles | No additional defect established in the inspected paths. |

## Deterministic verification

New Rust tests exercise these cases without production credentials or remote writes:

- 128 close/open attempts and 128 same-ID replacements while workers are held at a
  fixture gate: only 64 workers are admitted in each case. After release, the registry
  is empty, all 64 permits return, and a new worker can start.
- 128 alternating chat/file attempts against a loopback TCP listener that withholds
  the WebSocket upgrade: exactly 64 real sockets are admitted, 64 opens are rejected,
  and all worker permits return after the listener releases its sockets.
- Already-canceled chat/file requests do not dial. An account change during a file
  handshake prevents authentication with the stale capability.
- Three full batches of 24 RTC peers reject the extra peer, reject another owner's
  close request, release weak peer references on close, and restore all permits.
  A further fixture fills the 4 MiB binary queue, consumes its readiness event, then
  closes during a pending poll: the poll wakes, the queue empties, and a late offer
  operation is rejected.

The pre-change implementation was diagnosed from its admission/close ordering; no
completed red-baseline run is claimed. The socket fixture verifies the fixed bound
using actual TCP connections, rather than only counting logical IDs.

Passed checks:

- Rust integration target `codex_switch_lib_tests`: `remote_chat::` (82 tests),
  `native_rtc::`, and `web_server::` (54 passed, one ignored).
- `cargo clippy --manifest-path apps/desktop/src-tauri/Cargo.toml --all-targets -- -D warnings`.
- Rust formatting and Git whitespace checks.
- Desktop transport/workspace/sync regression suites: 19 files, 119 tests.
- `npm run build:desktop` and `npm run check:boundaries`.
- `npm --prefix apps/web run check` and `npm --prefix apps/web test`.
- `npm run check:quick` (also required by the commit hook).
- `npm run build:app --workspace apps/desktop -- --bundles nsis`, including embedded
  frontend asset validation and Windows runtime import checks; unsigned local test
  installer only.

Windows Rust checks use the repository's zero-debug dev/test profiles. Existing
desktop bundle-size/dynamic-import warnings are unrelated to these Rust changes.
The changed Rust modules are not exported to standalone Web or mobile Native;
no generated snapshots or child repositories were changed.

An initial direct `cargo build --release` failed because it reused Tauri's generated
`msvcrt.lib` override without the matching static-runtime linker arguments. Rebuilding
through the repository's `build:app` entry point cleaned the package artifacts and
passed. No source workaround or runtime validation exemption was added.

## Real Windows VM verification

Installed the local 2.4.5 NSIS test build in the authorized `win11` VM (ZH2), then
loaded its native local view and the physical ZH remote view read-only. Completed
three ZH-to-local-to-ZH round trips. Each observed return displayed P2P; the inspected
remote screenshot after the third round showed normal status. No test messages were
sent, and the physical ZH application was neither restarted nor upgraded.

The installed executable SHA-256 was
`396B2A2B52F6D150AC500DB71EFC93C1E04E4C53408574BCFB50FCB478F1FDAD`,
matching the executable extracted from the tested NSIS payload. The installer hash was
`6919BD010D5CCBF8191ED953B1E454A41880CF7CB355E17FAFB323A05468CD17`.
Tauri patches bundle information in the packaged executable, so its hash differs
from the unpatched top-level Cargo output. The temporary installer server was stopped.

The table reports three samples per phase, two seconds apart, from the same main
process (PID 10004). These are process totals, including unrelated background work;
they do not identify individual connections or directly measure frontend queues.
Times are UTC on 2026-11-30.

| Phase / sample window | Handles | Threads | TCP established / listening | UDP endpoints | Private memory (MiB) |
| --- | --- | --- | --- | --- | --- |
| Local before first remote load, 11:59:17-21 | 1090-1099 | 97-98 | 6 / 8 | 28-29 | 40.47-40.95 |
| ZH connected before switching, 12:01:35-39 | 1141-1148 | 100-101 | 12 / 13 | 39-40 | 45.60-45.63 |
| After three round trips, 12:11:31-35 | 1149-1167 | 98-101 | 9 / 13 | 38-40 | 47.65-47.81 |
| Further settled sample, 12:12:41-45 | 1150-1156 | 98-99 | 9 / 13 | 40 | 46.85-46.87 |

Established sockets and thread counts returned to or below the pre-switch remote
sample; UDP endpoints remained in the same range. Handles and private memory remained
slightly higher, with memory decreasing in the settled sample. This short observation
does not establish that every resource returned to baseline or rule out a slow leak.
Intermittent `SynSent` entries also occurred before switching. Those totals alone do
not establish duplicate remote GUI connections.

Switching preserves a mounted remote workspace, so these are retention/reuse checks,
not three close/reconnect cycles. Actual blocked-dial replacement and close recovery
are covered by the deterministic fixtures above. Real simultaneous remote hosts,
account switches, forced network outages, and a long-running soak were not exercised.
One diagnostic remote-command request after installation failed with a connection or
authorization error; after fresh device discovery a read-only retry succeeded. No
claim of error-free diagnostic transport is made.

Local evidence is preserved under `.codex-tmp/native-connection-audit/` (ignored test
artifacts, not repository sources): `build-verification.json`, the four
`vm-new-*.json` resource files, and the inspected `vm-new-local.png` (native/local)
and `vm-new-remote-after-switches.png` (native/remote ZH P2P) screenshots. Earlier
LAN evidence was preserved. Desktop local and remote entry points were exercised in
the VM; Web compatibility was checked by the hosted transport/Rust tests and the
standalone Web type checks and tests, without a fresh live Web session in this audit.

## Limits of the result

Blocking system proxy lookup, DNS, and WebSocket handshake are not made instantly
cancellable by this change. Existing connect and socket I/O timeouts still apply;
they are not a universal wall-clock deadline for every resolver or handshake case.
A canceled worker keeps its permit until it actually returns. During a slow dial
storm, new work can be refused at the existing capacity until old work exits.

Deterministic tests cover replacement, cancellation, account ownership, RTC close,
and bounded resource reuse. They do not establish indefinite leak freedom under
all network/proxy conditions, simultaneous real remote devices, OS suspension, or
all multi-account/multi-window interactions. No claim of exhaustive exclusion is made.
