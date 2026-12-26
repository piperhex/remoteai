# Native Codex message predictions through the local proxy

Codex Desktop checks the resumed thread's provider before requesting a
prediction. A custom provider ID can prevent `thread/sample` even when an
ordinary turn succeeds. Remote AI keeps the built-in `openai` ID for
eligible local Codex sessions. No manual edits to `config.toml` are needed.

## Using predictions

1. Start the local proxy, select a ChatGPT account for inference, and
   activate a ChatGPT account for the official login. The two selections
   can differ. A login is never selected automatically.
2. Use only official accounts. Clear any third-party fallback or image
   route. Reopen Codex after changing provider types so it reloads its
   configuration and resumes threads with the current provider.
3. Enable message predictions in the Codex editor settings. In an ordinary
   local thread outside plan mode, leave the input empty after a reply.
   Codex decides when to suggest a message. Some turns have no suggestion.

## Routing and history

- The built-in provider uses `openai_base_url` at
  `http://127.0.0.1:<listener-port>/codex-switch-official/v1`. This private
  path accepts only loopback requests authenticated with the selected
  login's OAuth bearer. The proxy strips client credentials before session
  capture and authenticates upstream using the inference account.
- Each WebSocket request is authorized again. A request for this path can
  only be forwarded to an official target, including after quota retries.
  After a switch, an old connection may be rejected until Codex reloads.
- No login, a third-party provider, a provider group, an aggregate, or a
  third-party image route or fallback keeps the existing
  `codex-switch-local` route. The same applies if the user has defined an
  `openai` provider or the proxy cannot safely replace a custom base URL.
  The Agent Hub GUI has its own provider and listener.
- Reapplying the proxy keeps the original configuration backup. Leaving
  the built-in route restores the previous base URL or removes the managed
  override. A user-edited external URL is preserved.
- Live switches update the thread database and desktop catalogs without
  rewriting open rollouts. The old provider alias stays available for
  existing threads. See [paginated history](paginated-history-provider-transitions.md).

## Isolated Windows regression

Set `CODEX_GUI_TEST_CLI` to the executable path of a local Codex CLI
(tested with 0.180.0 and 0.180.0-alpha.5.1). Run from the repository root
with Node available.

```powershell
cargo test --locked --manifest-path apps/desktop/src-tauri/Cargo.toml `
  --test codex_switch_lib_tests -- responses_ws::predictions:: --include-ignored
node --test scripts/codex-usage-recovery.test.mjs
```

The Rust fixtures run in subprocesses with temporary Codex homes, synthetic
accounts, a real local proxy, and loopback upstream servers. They exercise
turns, resume, and explicit `thread/sample` calls over WebSocket and HTTP.
They also fork a real paginated thread, compare its inherited bytes, and
check the child still reads the original turn across provider switches.
The Chromium test checks the usage indicator with simulated Codex queries.
Automatic display and Tab acceptance require separate Codex Desktop testing.
