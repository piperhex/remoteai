# Upload and reuse images over HTTP

## Official Codex accounts

ChatGPT login accounts reuse uploaded images by default for HTTP Responses requests.
Each computer has two independent settings. Changes apply to new requests, including when
the corresponding proxy is stopped at the time of the change.

| Entry point | Where to change it |
| --- | --- |
| External clients | Account management → Proxy settings → Reuse images in the local proxy |
| Agent Hub | Agent Hub settings → Proxy settings → Reuse images in Agent Hub |
| Remote mode and desktop Web | Agent Hub settings → Proxy settings → Both switches on the connected computer |

This includes eligible images from earlier messages and tool results. OpenAI controls retention
of the uploaded files. Turning off reuse bypasses uploads and cached references for that entry point.
It does not delete previous uploads. Local history and proxy previews keep the original image.
The optimization reduces transfer size. Image tokens may still be charged.

The HTTP proxy follows the [Codex file upload flow][codex-files].
After selecting the account it creates a file with `use_case=codex`, sends the bytes to the signed
storage URL without account credentials, confirms completion and replaces the inline data with
`file_id` on the outgoing request. The cache separates managed accounts and workspaces across
account switches and survives token refresh. A failed upload falls back to the inline image.
A successful WebSocket connection uses its existing [incremental transport](proxy-websockets.md).
A fallback to HTTP follows the originating proxy's image setting.

## Third-party providers

Open **Account management → Providers**, add or edit a third-party provider, set its service address,
then turn on **Upload and reuse images** and save. New providers and profiles without an explicit
choice start with the switch off. Changing the address requires opting in for that address.
The setting applies to new requests. Turning it off restores normal inline forwarding and leaves
previous uploads subject to the service's retention and deletion policies.

Enable it only for a service you trust to store pictures. This includes attachments and eligible
tool images already in the history of a conversation you continue after enabling it. The provider
and model must support image input, file creation and references in the selected API format.
A successful upload can persist at the service even if the model rejects the request. Check the
service's file limits, retention and pricing. A smaller HTTP request does not guarantee fewer
billable image tokens.

Both the AgentHub proxy and the local HTTP proxy use the saved profile on the computer performing
the request. In desktop remote mode, account management still edits the local computer. Manage the
remote computer's providers there or through its hosted desktop interface. Standalone Web and phone
clients can select a provider through their host and leave that host's choice intact.

## What goes over the wire

The proxy first selects the image route, aggregate member, credentials, model and API format. It
then adapts a copy of the final HTTP input. Local previews, saved conversations, the original
client request and the inputs used for protocol fallback keep their inline images. Each selected
member of an existing failover policy uses its own settings and files. The proxy never preloads
other providers or fetches external image URLs. No WebSocket connection is required.

| Selected HTTP protocol | File creation | Image sent to the model |
| --- | --- | --- |
| [OpenAI Responses](https://developers.openai.com/api/docs/guides/images-vision/) | Multipart `POST` to the sibling `/files` endpoint with `purpose=vision` | `input_image.file_id` with the original detail |
| [Anthropic Messages](https://platform.claude.com/docs/en/build-with-claude/files) | Multipart `POST` to the sibling `/files` endpoint with the Messages credentials | An image source with `type=file` and `file_id` |
| [Gemini GenerateContent](https://ai.google.dev/gemini-api/docs/files) | Resumable upload through `/upload/v1beta/files` for the selected service and path prefix | `fileData.fileUri` and `mimeType` |

The adapters handle Base64 PNG, JPEG, WebP and GIF data up to 50 MiB per image. They inspect user
image blocks and structured tool output, including Responses function and custom tool output,
[computer screenshots](https://github.com/openai/openai-python/blob/main/src/openai/types/responses/response_computer_tool_call_output_screenshot_param.py),
Messages tool results and Gemini function response parts. Text, tool arguments, arbitrary JSON,
external URLs and caller-supplied references stay under the existing protocol rules. File uploads
use generic filenames. Upstream file processing and size limits still apply.

Chat Completions, Agent Identity authentication, upstream Remote AI relays,
compaction and unrelated operations keep their existing behavior. The proxy also skips upload when
it cannot derive an unambiguous Files endpoint, including custom query strings other than Gemini's
`alt=sse`. A preset name alone says nothing about service compatibility.

## Reuse and recovery

- For third-party providers a content key covers provider ID, base address, actual file endpoint, protocol, credentials,
  configured headers, supported project and account headers, media type and decoded bytes.
  Simultaneous requests in one proxy process share each upload. Different images proceed independently.
- The local application cache holds `provider-image-references.sqlite3`. Its 4,096 entries contain
  opaque keys, file IDs or URIs, and expiry times. Protect this cache as local account data.
  Images and credentials stay out of the database. References stay out of provider sync and backups.
  The proxy respects an earlier upstream expiry and limits reuse to 30 days. Eviction, a new service
  or credential, clearing the cache, and expiry can require another upload. An unavailable disk
  cache limits reuse to the current process.
- Uploads disable redirects. Gemini requires a same-origin upload session at the expected path and
  a same-service file URI. A failed upload or unusable metadata keeps the inline image and pauses
  new uploads for that destination for 30 seconds. Previously cached, valid files remain usable.
  The model transport keeps its regular accounting. File creation does not create an extra model turn.
- Only a clear HTTP 400, 404 or 422 input rejection for a generated reference allows one extra model
  attempt for that failure. A stale cached reference is evicted and refreshed. A rejected new file
  or an unsupported reference uses the original image and pauses the optimization for five minutes.
  A second rejection after refresh stays visible. The optimization never retries ambiguous model
  transport errors, successful responses, accepted streams or replies carrying generation results.
  The same evidence stops protocol fallback, HTTP 429 backoff and aggregate failover from resending
  an image request after generation has begun. A genuine rate limit or unavailable endpoint still
  follows the existing retry and routing policies.

## Configuration and rollout

The optional `imageUploadEnabled` boolean and its field timestamp travel with the provider on the
existing `/sync/providers` and `/sync/providers/:id` contracts. Legacy writes without a choice
preserve the saved value for the same address. A stale grant from a different address cannot
authorize the selected endpoint. The account archive carries only the preference.

Apply [the idempotent database upgrade](../apps/admin/sql/20261223-provider-image-upload.sql)
and upgrade the admin backend before relying on cross-device synchronization. A legacy server that
explicitly rejects the new property receives one compatible sync request without the field or its
timestamp. The desktop keeps its local choice. Other sync errors remain visible.

## Local verification

From `apps/desktop/src-tauri`, run
`cargo test --locked --test codex_switch_lib_tests image_upload -- --test-threads=1`.
Set `REMOTEAI_IMAGE_TEST_CODEX` to the local Codex executable to include the app-server fixture.
It uses an isolated Codex home, dummy credentials, local PNG assets and a loopback service.
The fixture exercises a user attachment, a follow-up, a tool image, CLI restart and thread resume.
The [Codex 0.180.0 input schema](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/app-server-protocol/schema/json/v2/TurnStartParams.json#L640-L677)
describes the reference form. Loopback checks verify the wire format and routing.
The official route tests use a separate loopback server for file creation, storage, finalization and model requests.
They exercise both entry points, account isolation, expired IDs and upload failures. Live account checks require
separate authorization.

[codex-files]: https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/codex-api/src/files.rs
