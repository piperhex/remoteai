# File connections and P2P reuse

Desktop, Web and Native clients send file control requests (open, manifest, block credit and cancel)
as authenticated chat RPCs. Encrypted file records use the binary transport with separate keys,
backpressure and transfer epochs. Local desktop downloads retain their local backend.

## P2P

Transport v2 peers advertise `fileConnectionV1` and `sharedBulkV1` in authenticated ping/pong frames.
When both support reuse, files and mapped TCP streams keep the native binary channel or the negotiated
WebRTC file DataChannel on the existing peer. This avoids a second file ICE negotiation. Chat RPCs
have their own delivery queues. On a shared WebRTC peer, binary writes use a smaller send queue
and yield between bursts so heartbeats and chat messages can run during large transfers. Closing the
file DataChannel leaves the chat channel running.

The binary transport follows chat's direct or relay mode. If a direct path only carries RPCs, for
example over TCP, file records can use an available relay subject to the account quota. A path change
fences queued file writes. Cleanup for an old transfer epoch cannot remove a resumed receiver.
Verified checkpoints remain available for resume. Mapped TCP streams
retain their authenticated byte offsets and retry pending frames on the available path.

When both peers advertise `fileConnectionV1` and one lacks `sharedBulkV1`, the existing independent
file peer still handles its own ICE generations, keepalive and DataChannel. Its SDP and ICE messages
carry `lane: "file"`. Older peers without `fileConnectionV1` retain their original binary behavior.

## Relay

The coordinator issues an endpoint-specific `fileRelay` capability in `peer-open`, `paired` and `resumed`.
Clients connect to the existing `/device-chat` route with `?channel=file` and send
`file-relay-authenticate` containing only the session ID and capability. The socket accepts CSF1 file
records for that session, never chat RPCs. Files retain end-to-end encryption and account quota metering.

Each source reader waits for the bounded destination queue. This applies TCP backpressure on the file
socket while the chat reader remains available. Once negotiated, peers never fall back into their chat socket when
the file socket is unavailable. Legacy peers can still receive their existing binary relay format.
Legacy file queue exhaustion fences file records and emits `file-relay-reset`, preserving the chat session.
Main-session recovery or revocation closes its file sockets and invalidates the previous capabilities.

Desktop file sockets use Rust's existing cloud endpoint and system proxy dialer, separate cancellation,
bounded raw IPC batches and acknowledgements. Android's dedicated socket delivers records directly to
the native download engine; Web and iOS use the shared browser-compatible adapter. Android native module
changes require a rebuilt application. Updating only Web cannot update installed desktop or Native code.

## Verification

`apps/admin/internal/devices/file_relay_test.go` exercises capabilities, revocation, legacy compatibility,
queue limits, successful-byte billing and an 8 MiB slow transfer while chat continues. Desktop's
`e2e/file-connection.pw.ts` exercises shared and mixed-version WebRTC peers in Chromium, checks peer
counts and verifies chat survives closing the file channel. It also exercises a separate file relay.
`src/remoteChat/sharedPeer.integration.test.ts` runs both encrypted endpoints over a simulated native
route and switches mapped traffic between direct and relay. Rust tests cover capability-only
authentication and raw IPC. Native tests cover separate socket negotiation and failure isolation.
