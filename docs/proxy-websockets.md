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

Each CLI connection keeps the latest usable response and at most one upstream connection. Before sending
a continuation, the proxy reconstructs the full input for image routing, account selection, provider
conversion, history and accounting. It forwards only the new input when the selected credentials,
endpoint, model, proxy route and transformed input prefix still match the live socket. A fresh socket
or changed route gets the full context. A missing response ID on another client cannot fetch history.
The proxy acknowledges `generate: false` locally and preserves its initial developer instructions.
A continuation that exceeds the 64 MiB context limit is rejected. No images are stripped to fit.

Before reusing an upstream socket, the host checks its age. At 59 minutes it opens a new socket and
sends the full context without `previous_response_id`. This leaves a minute before the service's
one-hour limit. The check runs between requests and never interrupts a reply in progress.

An explicitly refused upstream upgrade falls back to HTTP with the full input. Providers requiring
protocol conversion continue through their existing HTTP adapters. An explicit opening rejection such
as `previous_response_not_found` can still be handled by rebuilding the full request.
See the [Responses WebSocket guide](https://developers.openai.com/api/docs/guides/websocket-mode/).

## Steering a running reply

When the CLI sends a `response.interrupt` with the current response ID and
`mode: "discard_partial_items"`, the host forwards it on the active upstream WebSocket.
It reads control frames while a response is streaming, including during a pause in output.
Stale IDs and duplicate interrupts have no effect. Each new `response.create` still goes
through authorization, routing and usage capture in arrival order.

The CLI supplies the actual additions in its next create. A matching `response.incomplete`
with reason `interrupted` ends the old generation. The proxy retains finalized items,
including completed tool calls, and discards unfinished items. If an upstream rejects that
response ID later, the proxy rebuilds the input using the retained items and the new input.

- During backoff or a pending upgrade, steering cancels the planned continuation. The next
  create includes the new instructions and the progress already saved by the CLI.
- During a resumed generation, the proxy translates the visible ID to the new upstream ID.
  The two-second interrupt deadline includes waiting for that ID. If the new connection
  stays silent, the proxy closes it and uses the last confirmed progress for the next create.
  If the server disconnects independently before its first event, the request outcome is
  uncertain and the proxy stops without replaying it.
- If the upstream rejects the interrupt or fails to end the response within two seconds,
  the proxy retires that socket. It can finish the interruption locally when the stream is
  safe to discard. Uncertain tool activity blocks replay of that generation.
- For Codex, a matching `response.interrupt.accepted` followed by
  `response.output_item.interrupted` can confirm that the service discarded a local
  function or custom tool draft. If the final `response.incomplete` never arrives, the
  proxy ends that generation locally. The next create carries the new instructions and
  confirmed history on a fresh connection. The proxy never submits the draft. A pending
  result, completed tool, hosted action, conflicting identifier or unexpected output
  prevents this local stop.

In the Codex 0.180.0 loopback tests, Lite models sent the interrupt frame and non-Lite
models acknowledged `turn/steer` without sending it. For non-Lite Agent Hub requests, the
host captures the unique active generation for the thread and expected turn before the RPC.
It signals that generation only after a matching success and a WebSocket `response.created`.
Two accepted messages can share one interrupt. A late acknowledgement cannot target a later
generation, even within the same turn.

External clients must send their own interrupt frame. An HTTP fallback has no WebSocket
control channel. Messages left in the send queue do not interrupt a generation.

Local diagnostics record `responses_interrupt` for matched steering requests. `forwardMs`
measures the time from recognizing the frame or RPC confirmation to flushing the upstream frame. It is null
when no frame was flushed. `finishMs` measures time to termination on the host. The outcome
is `upstream`, `local` or `completed` when ordinary completion won the race. These durations
exclude time spent in the UI before submission and in the CLI preparing the next request.

## Automatic recovery

### Codex CLI retries

Codex CLI stamps each WebSocket create with `client_metadata.x-codex-ws-stream-request-start-ms`.
Both listeners use this timestamp to select the CLI retry behavior. Authorization still runs for
every create. A client without this marker keeps the existing proxy recovery behavior, including
one transparent reconnect for an opening HTTP 400 `websocket_connection_limit_reached`.

For a safe CLI retry the proxy retires the client connection. Codex rebuilds the request from
its history, including the original instructions, images and confirmed tool results. It owns the
retry delay and the decision to switch to HTTP. In tests with Codex 0.180.0, repeated connection
expiry caused five WebSocket retries followed by HTTP streaming.

| Upstream signal | What Codex receives |
| --- | --- |
| `websocket_connection_limit_reached` at any point | The original error event with any `Retry-After` headers. |
| Close 1012 or 1013, even before the first event | The same close code and an empty reason. |
| Another transient transport failure after a safe opening | Close code 1011 with an empty reason. |
| Raw reset after submission and before the first event | A terminal interruption because delivery is uncertain. |

Codex dispatches a local function or custom tool when it receives `response.output_item.done`.
It can discard an unfinished call when only its opening and matching argument deltas arrived.
The host never completes or runs that draft. A completed call without a result, hosted tool
activity, mismatched deltas, unknown events, policy failures and invalid frames block this retry.
The proxy also prevents a second CLI retry loop during host recovery or steering.

### Host recovery

The proxy handles confirmed unsent requests and continues partial text after a transport
disconnect. The host waits **1, 3, 5, 7 and 10 seconds** before successive retries. The five
delays total 26 seconds. Total recovery time also includes the liveness probes, connection
handshakes, uploads and waits for upstream responses. Another disconnect during recovery
consumes the same retry budget. Each attempt checks the listener, WebSocket setting, credentials
and spending limits again, then uses the usual routing and accounting pipeline.

After each backoff and again before submitting the recovered request, the proxy sends a ping
with a fresh nonce. Each probe has five seconds to send the ping and receive the matching pong.
If the client stays silent, the host cancels the socket reader, closes the connection and releases
queued messages. A matching steering request during the probe stops recovery and keeps the client
connection available for the new instructions.

| Progress at disconnect | Action |
| --- | --- |
| Lost handshake or frame confirmed unsent | Reconnect and send the original input. |
| Assistant text in progress | Keep the available text in the transcript and request a continuation with the full context. |
| All tool results are confirmed | Include the results once and continue from them if Codex did not take over. |
| Uncertain tool activity or submission without a checkpoint | Stop and report the interruption to the client. |
| All five retries spent | Keep the failure and manual retry controls available. |
| User presses Stop | The CLI closes its socket. The host checks for a fresh pong before sending another request. |

The continuation uses a temporary model instruction. It adds no user message and never finalizes a
partial tool call. Codex keeps messages added during recovery in order. Rebuilding the context may
incur additional usage. The model may repeat some wording at the boundary. A continued reply can
anchor a later delta after completion or a confirmed steering interruption.

The proxy ignores blank frames without extending the response deadline. It can preserve a single
identified plain-text part up to 1 MiB as an incomplete assistant item. Invalid frames, policy closes
and ambiguous HTTP fallback failures do not trigger wire replay. Closing the downstream
client or restarting the host ends this recovery process.

### Agent Hub conversation retries

The host can also continue a live conversation when the CLI finishes a turn as failed with the
proxy's HTTP 400 `upstream_disconnected` envelope and `client.proxyWebSocket.interrupted` marker.
This works with or without a `proxy_reason`. After the delay it checks the latest turn ID and
status, the activity of the root conversation and both message queues. It uses the same
continuation as the Retry button, preserving the model, effort and approval settings. It never
resubmits the original user message, tool arguments or outstanding command. A continuation
can incur additional model usage. Check uncertain external side effects before repeating them.

Agent Hub binds the five attempts to the live thread and turn IDs. Proxy recovery and subsequent
continuations spend the same budget. A fresh user turn has its own budget. Standalone clients
retain a separate budget per create. The CLI's own retry policy for safe connection expiry and
restart handoffs above is independent.

All viewers use one host timer. The latest failed turn carries a transient `connectionRetry`
with its error ID, attempt and deadline. Retry now and Stop automatic retries both target this
specific error. A new message, stop, archive or deletion cancels the pending continuation.
Opening history or reconnecting a viewer cannot start a timer. An ordinary failure or a
successful turn ends the chain. The original error and timestamp stay in the conversation.
Offline copies omit the countdown. A cancellation received during a history read supersedes
that read's countdown for the same error. A pending retry suppresses intermediate failure
notifications, so only a terminal failure or the final successful turn alerts the phone.

In the local proxy diagnostics, check `responses_socket_error` for the transport cause, including a
numeric close code when available. The proxy omits remote close reasons and frame bodies.
`responses_stream_interrupted.partialText` indicates whether a partial item was available for the client.
`responses_recovery_scheduled` records the attempt, delay and whether the request is a continuation.
`responses_cli_retry` records when Codex takes over. The proxy keeps that attempt in diagnostics
without adding it to the proxy error list. A handoff alone cannot confirm the outcome of the next
request. Terminal errors continue to appear in the error list.

To run the optional end-to-end regression in PowerShell, set `CODEX_GUI_TEST_CLI` to a local Codex
executable (tested with 0.180.0). Run from the project root with Node.js installed.

```powershell
$env:CARGO_PROFILE_DEV_DEBUG = "0"
$env:CARGO_PROFILE_TEST_DEBUG = "0"
cargo test --locked --manifest-path apps/desktop/src-tauri/Cargo.toml --test codex_switch_lib_tests -- `
  --include-ignored --test-threads=1 --nocapture connection_retr responses_ws codex_gui::push_notifications::
```

The CLI tests use isolated homes, temporary listeners, test credentials and a synthetic image.
Both proxies exercise a custom provider and a simulated official account. In each case the upstream
receives the image once, then only the tool result and the new question on the same connection.
Additional cases cover steering, reconnection, CLI restart, rejected upgrades and ambiguous disconnects.
The service restart case closes with 1012 after 178 custom tool input deltas, expires the next
connection after opening metadata and checks that the completed tool ran once. A separate case
exhausts the CLI retry budget and checks the HTTP fallback and follow-up request.
The interrupted draft case sends 16 tool input deltas on each side of the acknowledgement,
then the item interruption and timing metadata without a terminal event. It verifies that
both additions arrive in the same turn and the previous tool result appears exactly once.
The partial-text case disconnects after 27 deltas, checks the CLI transcript and exercises a new user turn.
The steering fixture streams until a matching interrupt arrives, with a one-second limit.
It checks two additions in order, one dynamic tool invocation, one result and a later follow-up.
The same fixture steers during backoff and resumed output. Non-Lite Agent Hub tests pass
the CLI's actual RPC parameters and acknowledgements through the host's capture and confirmation
steps. Additional cases cover silent clients at both probes, cancellation, tool results and all
five backoff delays.
On Windows the Agent Hub tests also exercise the installed CLI against a local WebSocket
service, race a pair of manual retries and wait out the five real timers during continuous failure.
The external CLI runs the managed token command using the desktop binary built by Cargo.
All upstreams run on loopback. These tests do not access a live account.
