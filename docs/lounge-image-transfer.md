# Online chat image delivery

Measure two separate delays. The first ends when the recipient decodes a thumbnail.
The second ends when the original image element finishes loading from local storage. Start both clocks
at the arrival of the message on the recipient's socket. Also measure send to display to
include thumbnail preparation and recipient discovery.

## Compatibility and rollout

Deploy the updated Admin gateway before relying on either client capability. The existing
authenticated WebSockets carry optional fields. There are no new HTTP routes or schema changes.

| Capability | Negotiation | Fallback |
| --- | --- | --- |
| Encrypted thumbnail | The message socket offers `imageKeyV1` and `groupImageKeyV1`. The gateway advertises `imagePreviewV1` in `ready`. | Send the ordinary signed attachment when unsupported, slow or invalid. |
| Original image stream | Both attachment sockets opt into `binaryRelay`, `fileBulkV1` and `imageStreamV1`. Check `sync-registered` and each `attachment-peer`. | Older peers continue using the encrypted attachment request protocol. The original remains available without a thumbnail. |
| Temporary encrypted original | `imageCacheV1` is opt-in on the server. A signed grant limits its lifetime. | Read from an authorized sender device. An unavailable copy never prevents rediscovery. |

The Admin deployment guide covers the two feature flags and memory limits. Disabling
`LOUNGE_IMAGE_STREAM_ENABLED` disables binary image streams and temporary copies on new
connections. Thumbnail delivery can continue independently.

## Delivery and privacy

1. Prepare a JPEG up to 180 pixels on its longest side and 12 KiB while saving the original
   and asking for public keys. Skip preview preparation after 750 ms. Direct and group sockets
   use separate X25519 key pairs. Group responses have 64 entries including anonymous padding.
   A device outside that set can still download the original. Mobile clients batch key
   envelopes on the native codec worker. Older builds fall back to time-sliced JavaScript
   within the same deadline. A timeout never prevents sending the original attachment.
2. Use a fresh random message key and nonce. Derive independent wrapping, thumbnail and copy
   keys with HKDF-SHA256. Bind the authenticated preview to the message, sender, audience and
   image descriptors. Use XChaCha20-Poly1305 for the preview and key envelopes. The gateway
   forwards only the matching envelope. Key distribution relies on the authenticated gateway.
3. Keep previews and copy keys out of saved and synchronized messages. Show a preview while
   the shared transfer runs, including during retry. Opening and copying require the original.
   Visible cards and background receipt handling share the download. A receipt requires all
   images in that message to be committed successfully.
4. Verify a fresh grant for every image. Reuse an encrypted device link for up to eight
   active streams in the same direction. Release each independently. Reclaim idle links
   after about a minute. Other devices must prove that they hold a requested image.
5. The receiver grants a 2 MiB window on a confirmed relay. A direct or undecided path starts
   with at most 1 MiB for a single stream and 256 KiB per stream when sharing the link. This
   limits bursts even when the local RTC queue drains faster than data reaches the peer.
   The sender streams authenticated binary records of at most 16 KiB. The receiver replenishes
   credit at half a window, adjusting to the current route without revoking previous credit.
   It reorders records during a path switch and checks sequence, offsets and total length.
   Relay traffic uses the existing accounting and backpressure. A failed or partial transfer
   cannot commit a file. A failed stream can retry through ordinary device discovery.

Temporary copies are **off by default**. Enabling them costs another upload for eligible
originals up to 2 MiB. After upload, an authorized recipient that received the live message
and still holds its key can recover within the signed ten-minute window even if the sender
disconnects. Process restarts discard copies. A recipient offline during delivery still needs
normal message redelivery. Review retention notices before enabling this feature.

## Local relay measurements

On December 21, 2026, seven alternating trials compared the previous shared client
(`a82232e`) and the updated client (`2935991`) against the same local Go gateway (`3ff22eb`).
Each trial used fresh Chromium contexts and repeated the same pair of ~1 MB PNGs for both
clients. Each browser-to-gateway connection had 100 ms of simulated round-trip delay with
no added bandwidth limit. The test exercised the real client controller, image component,
IndexedDB and gateway sockets with test identities and simulated accounting. All 28 original
images matched the sent bytes.

| Median elapsed time | Previous | Updated |
| --- | ---: | ---: |
| Message arrival to first thumbnail | Unavailable | 9.3 ms |
| Message arrival to first original | 2765.5 ms | 600.2 ms |
| Message arrival to second original | 2728.7 ms | 359.2 ms |
| Send action to first thumbnail | Unavailable | 219.6 ms |
| Send action to first original | 2900.4 ms | 810.7 ms |

Preparation increased the median time from the send action to placing the first message
on the wire from 34.2 to 109.0 ms. The median transfer used 69 binary records and 6
control frames in place of 683 chat frames. All seven second images reused their first
image's session. These measurements exclude public network congestion and production
workloads. Low upload bandwidth can still dominate the time to the full image.

In separate trials, a FIFO queue on each WebSocket direction simulated the time required
to send the frame bytes over a constrained link. Both legs retained the 100 ms round-trip
delay. Each trial repeated both images for both clients and verified all original bytes.

| Limit | Trials | Send to updated first preview | Arrival to previous first original | Arrival to updated first original |
| --- | ---: | ---: | ---: | ---: |
| 10 Mbps | 5 | 236.6 ms | 3333.5 ms | 1423.3 ms |
| 2 Mbps | 3 | 300.6 ms | 7828.2 ms | 4868.7 ms |

The first visible image and the full original have different latency. The figures below
include all client preparation and message delivery time, measured from the send action.

| Limit | Previous first visible image (original) | Updated first visible image (preview) | Updated original |
| --- | ---: | ---: | ---: |
| None | 2900.4 ms | 219.6 ms | 810.7 ms |
| 10 Mbps | 3467.9 ms | 236.6 ms | 1649.7 ms |
| 2 Mbps | 7966.3 ms | 300.6 ms | 5159.7 ms |

All 15 trials across the three bandwidth settings reused the first image's session for
the second transfer. In a separate four-image test, the gateway reclaimed the idle session
after 60.068 seconds. The third image established a new session and the fourth reused it.

## Direct transfer checks

Both Chromium clients ran on one Windows host. Signaling used a local gateway with a
simulated 50 ms round trip per client. WebRTC itself had no simulated delay or bandwidth
limit. The gateway allowed images up to 5 MiB for these tests. Each message below was
acknowledged after all of its originals were saved. All 117 images matched the sent bytes.
No original data records used the relay.

| Direct scenario | Messages | Images | Median time to receipt | Maximum |
| --- | ---: | ---: | ---: | ---: |
| Consecutive sends on one session | 20 | 20 | 95.6 ms | 283.0 ms |
| Singles of ~1 MB and ~3 MB, five sessions | 25 | 25 | 250.0 ms | 330.9 ms |
| Three ~1 MB images at once, five sessions | 15 | 45 | 239.5 ms | 1532.0 ms |
| Three ~3 MB images at once, three sessions | 9 | 27 | 515.0 ms | 766.6 ms |

These figures measure message arrival to the receiver sending the receipt. They do not
include initial message preparation or simulate public WebRTC network conditions.

## Regression checks

Run the Go tests from `apps/admin`, then the client tests from `apps/desktop`.

```sh
go test ./internal/lounge ./internal/devices ./internal/platform
go test ./internal/server -run TestKong
```

```sh
npx vitest run --config scripts/vitest.config.ts src/lounge src/remoteChat/bulkTransport.test.ts
node ../../scripts/test-playwright.mjs --config scripts/playwright.lounge-attachments.config.ts
```

For the physical Android suite, install the independent `lounge-images.init.gradle` test build,
set `LOUNGE_ANDROID_SERIAL` to the test device and select `lounge-image-android.pw.ts`.
The fixture uses a local coordinator and restores its temporary port and font scale.

For performance comparisons, alternate fresh legacy and updated browser pairs, using the
same local gateway and network settings. Block direct signalling for relay trials. Repeat an
image immediately on each pair to distinguish first and reused connections. Verify original
bytes, receipt timing, session IDs and the number of discovery messages. Test three distinct
images in one message under a shared relay limit. Exercise direct transport separately and
record the actual path. With temporary copies enabled, wait for the complete encrypted upload,
disconnect the author before allowing the viewer's request and compare every recovered byte.
Repeat with the sender disconnected after the viewer has written partial data. Check that
the partial sink is aborted before fetching a fresh copy and the receiver never acknowledges
an incomplete image. Both direct and group messages passed these two interruption cases
with a ~1 MB PNG and the first 18 records allowed through for the partial transfer.
