# Model proxy connections

Agent Hub and the external local proxy have separate WebSocket preferences on each computer.
Both default to enabled. HTTP streaming remains available.

| Client | Setting | When it takes effect |
| --- | --- | --- |
| Agent Hub | Agent Hub settings → Proxy settings | The next idle send |
| External Codex CLI | Account management → Proxy settings | Restart open CLI sessions |
| Remote mode and desktop Web | Agent Hub settings → Proxy settings | Applies to the selected computer |

Agent Hub keeps an idle connection for 5 minutes by default. **Disconnect when idle** accepts
1–60 minutes. Active replies, approvals, goals, terminals and queued work can delay cleanup.
Closing the connection preserves conversation history.

## Request routing

The proxy reuses a live upstream connection only when the account, endpoint, model, route
and preceding input match. Otherwise it sends the full context on a new connection.
If a service explicitly refuses the WebSocket upgrade, the proxy can fall back to HTTP.
Providers that require protocol conversion use HTTP adapters.

## Reusing images over HTTP

Image reuse can reduce repeated transfers when a conversation contains attachments or tool screenshots.
The service may still bill image tokens and retain uploaded files. Enable it only for a trusted service.

| Connection | Setting on the computer making the request | Default |
| --- | --- | --- |
| External Codex with a ChatGPT account | Account management → Proxy settings → Reuse images in the local proxy | On |
| Agent Hub with a ChatGPT account | Agent Hub settings → Proxy settings → Reuse images in Agent Hub | On |
| Third-party provider | Account management → Providers → Upload and reuse images | Off |

A provider must support file creation and image references. Changing its service address requires
a new opt-in. Disabling reuse affects future requests and leaves existing uploads at the service.

Responses, Anthropic Messages and Gemini GenerateContent support file references when the service
allows them. Chat Completions uses inline data. The cache separates providers, endpoints and credentials.

## Interrupted replies

After a disconnect, check task progress before resending. Export diagnostics from Settings on the
host. In `logs/local-proxy-diagnostics.jsonl`, use `requestId` to match `request_received` with
`upstream_http_result`, `response_stream_error` and `response_stream_finished`. HTTP 200 alone does
not confirm a complete reply. Remove sensitive data before sharing logs.
