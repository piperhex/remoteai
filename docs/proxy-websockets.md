# Responses WebSockets

Agent Hub and the local proxy have independent WebSocket preferences on each computer. Both default to
on. Saved choices, including explicit opt-outs, survive upgrades. HTTP and SSE remain available in either state.

| Client | Setting on the selected computer | When a change takes effect |
| --- | --- | --- |
| Agent Hub | Agent Hub settings → Proxy settings | On the next idle send. An active reply continues. |
| External Codex CLI | Account management → Proxy settings | Restart open CLI sessions after changing the setting. |
| Remote desktop mode and desktop Web | Agent Hub settings → Proxy settings | Both switches control the connected computer. |

With Agent Hub WebSockets enabled, **Disconnect when idle** accepts 1–60 whole minutes and defaults to
5 minutes. Press Enter or leave the field to save. Turning WebSockets off hides the field and preserves
the saved value. The external CLI manages its own connection lifetime.

Agent Hub checks idle conversations every 30 seconds. After a reply finishes, an idle WebSocket session
normally closes at the first check after its configured delay. Changes apply at the next check, including
for conversations already idle. HTTP sessions keep their one-minute idle delay. Active turns, approvals,
active goals, background terminals and queued work defer cleanup. An upstream service or a network failure
can close a connection earlier. Disconnecting leaves the conversation history intact.

The managed providers are `codex-switch-gui` and `codex-switch-local`. The latter also has a direct
official compatibility configuration when the proxy stops. That configuration keeps its own transport
policy. A manually managed CLI provider must enable `supports_websockets` independently.

A CLI connection owns one latest completed response and at most one upstream connection. Before sending
a continuation, the proxy reconstructs the full input for image routing, account selection, provider
conversion, history and accounting. It forwards only the new input when the selected credentials,
endpoint, model, proxy route and transformed input prefix still match the live socket. A fresh socket
or changed route gets the full context. A missing response ID on another client cannot fetch history.
The proxy acknowledges `generate: false` locally and preserves its initial developer instructions.
A continuation that exceeds the 64 MiB context limit is rejected. No images are stripped to fit.

An explicitly refused upstream upgrade falls back to HTTP with the full input. Providers requiring
protocol conversion continue through their existing HTTP adapters. An explicit opening rejection such
as `previous_response_not_found` can still be handled by rebuilding the full request.
See the [Responses WebSocket guide](https://developers.openai.com/api/docs/guides/websocket-mode/).

## Automatic recovery

When WebSockets are enabled, the host handles transient upstream disconnects within the current Codex
turn. Each client `response.create` has up to five retries, after 1, 2, 4, 8 and 16 seconds. Another
disconnect during recovery consumes the same budget. Each attempt checks the listener, WebSocket
setting, credentials and spending limits again, then uses the usual routing and accounting pipeline.

| Progress at disconnect | Action |
| --- | --- |
| Lost handshake or frame confirmed unsent | Reconnect and send the original input. |
| Assistant text in progress | Keep the available text in the transcript and request a continuation with the full context. |
| A tool result is available and all calls are accounted for | Include the results once and ask the model to continue from them. |
| Tool activity with an unknown outcome, ambiguous submission without a checkpoint, or exhausted retries | Stop and ask the user to check the conversation before retrying. |
| User presses Stop | The CLI closes its socket. The host checks for a fresh pong before sending another request. |

The continuation uses a temporary model instruction. It adds no user message and never finalizes a
partial tool call. Codex keeps messages added during recovery in order. Rebuilding the context may
incur additional usage. The model may repeat some wording at the boundary. Only a completed response
on the new socket can anchor a later delta.

The proxy ignores blank frames without extending the response deadline. It can preserve a single
identified plain-text part up to 1 MiB as an incomplete assistant item. Invalid frames, policy closes
and ambiguous HTTP fallback failures do not trigger automatic continuation. Closing the downstream
client or restarting the host ends this recovery process.

In the local proxy diagnostics, check `responses_socket_error` for the transport cause, including a
numeric close code when available. The proxy omits remote close reasons and frame bodies.
`responses_stream_interrupted.partialText` indicates whether a partial item was available for the client.
`responses_recovery_scheduled` records the attempt, delay and whether the request is a continuation.

To run the optional end-to-end regression in PowerShell, set `CODEX_GUI_TEST_CLI` to a local Codex
executable (tested with 0.180.0). Run from the project root with Node.js installed.

```powershell
$env:CARGO_PROFILE_DEV_DEBUG = "0"
$env:CARGO_PROFILE_TEST_DEBUG = "0"
cargo test --locked --manifest-path apps/desktop/src-tauri/Cargo.toml --test codex_switch_lib_tests responses_ws -- --include-ignored --test-threads=1
```

The CLI tests use isolated homes, temporary listeners, test credentials and a synthetic image.
Both proxies exercise a custom provider and a simulated official account. In each case the upstream
receives the image once, then only the tool result and the new question on the same connection.
Additional cases cover steering, reconnection, CLI restart, rejected upgrades and ambiguous disconnects.
The partial-text case disconnects after 27 deltas, checks the CLI transcript and exercises a new user turn.
Other cases exercise two additions during recovery, cancellation, tool results and the full 31-second wait.
The external CLI runs the managed token command using the desktop binary built by Cargo.
All upstreams run on loopback. These tests do not access a live account.
