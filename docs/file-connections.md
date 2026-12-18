# File connections and P2P reuse

Desktop, Web and Native clients send file control requests (open, manifest, block credit and cancel)
as authenticated chat RPCs. Encrypted file records use the binary transport with separate keys,
backpressure and transfer epochs. Local desktop downloads retain their local backend.

## Session startup and recovery

Transport v2 starts ICE and encrypted relay probes in parallel. The desktop sends the host key
before its first probe. The viewer verifies the key before sending its own. A successful round
trip makes the relay ready for requests even when WebRTC is still processing an offer or answer.
SDP and ICE signals stay ordered within each peer generation, leaving the coordinator free to
deliver chat messages and session updates.

The first 250 ms favor the relay when available. A confirmed direct path can take over if the
relay is silent, disconnected or blocked by quota. While the relay is healthy, the direct path
must stay healthy for three seconds before taking over. Both paths keep exchanging encrypted
probes every second. A viewer can restore its relay socket without closing an active direct peer.

On direct disconnection, a healthy relay can immediately carry outstanding chat messages. An
optional `fallbackFor` in its encrypted ping identifies the last direct probe received from
the peer. A newer confirmed direct round trip supersedes a delayed notice. Older clients ignore
the field and still detect failures through their own probes. A silent direct path expires after
three seconds. Chat uses sequence numbers to suppress duplicates. Files resume from verified
checkpoints under the download manager's retry policy.

## P2P

Transport v2 peers advertise `fileConnectionV1` and `sharedBulkV1` in authenticated ping/pong frames.
When both support reuse, files and mapped TCP streams keep the native binary channel or the negotiated
WebRTC file DataChannel on the existing peer. This avoids a second file ICE negotiation. Chat RPCs
have their own delivery queues. Shared JavaScript WebRTC writes can fill the existing 256 KiB
transport window (16 full records). They wait for the 64 KiB low-water event when full. If the
channel drains continuously, the sender yields after a window to let chat and heartbeats run.
Closing the file DataChannel leaves the chat channel running.

When the desktop opens a download, it prefers the native WebRTC sender if already available, even
when the mesh channel opened first. Rust can then read, encrypt and send the file without passing
each batch through the WebView. The sender and negotiated record size stay fixed for the transfer
epoch. An RTC channel that opens later can serve the next download. It does not displace a running
transfer or move mapped TCP streams. Mesh-only downloads keep the binary bridge.

On a shared native RTC peer, the desktop accepts two block credits but finishes the first block
before sending the second. Android can verify and store it, then request another while the second
is in flight. Separate downloads still take turns. Native direct chat writes have a separate queue
from incoming and relay cryptography, so a blocked SCTP write cannot hold up the standby probe.

The native file queue includes bytes awaiting acknowledgement. It starts at 128 KiB and measures
the time spent sending each 256 KiB of records, excluding IPC and disk waits. The usual high/low
watermarks are 192/128 KiB. Sustained backpressure reduces them to 96/32 KiB so chat can get through.
Two blocks' worth of consecutive moderate waits allow the window to grow to 320/256 KiB for links
with a longer round trip. A single slow start does not keep that peer in the smallest window.
Consistently fast sends restore the usual window on the same connection.
The limits apply to queued bytes, with no fixed transfer-rate ceiling. Independent file peers and
native conversation sync retain their existing 1 MiB window.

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
When either endpoint goes offline, both clients stop file relay retries until the coordinator
issues credentials again. A rejected file credential also pauses retries. A file socket that
drops on its own retries after one second. Neither case tears down a healthy direct peer.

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
`src/remoteChat/relayStartup.integration.test.ts` pauses key verification and SDP processing on
each side. `e2e/hot-chat.pw.ts` checks the first relay request during a stalled negotiation
and the upgrade to the original WebRTC peer.
