# Desktop ICE socket lifecycle

This directory contains the library sources of `webrtc-ice` 0.17.3 from crates.io.
The original crate SHA-256 is
`637ddc05fdc7d3da6471961433e18511c8544abd19c7519dac0899fde2ff84ec`.
The upstream source is [webrtc-rs/webrtc at a3c3f4d](https://github.com/webrtc-rs/webrtc/tree/a3c3f4dff44f2c935be3535ae94330770cd50dbd/ice).
The MIT and Apache 2.0 licenses and upstream README are included.
The normalized manifest omits the unused `ping_pong` example target.

## Local changes

- `agent/agent_internal.rs`, `agent/agent_selector.rs` and `agent/mod.rs` release
  selected, nominated and queued candidate pairs on failure, restart and close.
  An ICE transport retained by DTLS can otherwise keep the underlying Tokio UDP
  sockets bound. A stop notification also guards late candidate and pair updates.
  `agent/agent_test.rs` checks that terminal failure clears all three references
  while the transport handles are still alive.
- `agent/agent_gather.rs` observes that notification while resolving servers,
  gathering server-reflexive candidates or requesting TURN allocations. The
  TURN listener is explicitly closed when allocation is cancelled.
- `udp_network.rs` and `agent/agent_gather.rs` allow one optional host socket
  factory per ephemeral gathering round. The desktop implements it in
  `src/native_rtc/udp.rs`. A factory can leave any address to the standard
  allocator. Explicit filters, loopback, virtual networks, mDNS advertisement,
  1:1 NAT and port ranges keep the original allocator. Upstream mux mode
  skips server-reflexive gathering, so it cannot replace this hook.
- The ephemeral configuration also accepts per-agent IP exclusions for Agent Hub
  chat. Host addresses are checked before allocation. With exclusions, STUN
  sockets bind an eligible address before probing and skip gathering if no source
  is allowed. Both host and mapped candidates honor the selected IP families.
  The desktop socket tests cover both families, blocked mappings and the case
  where every possible STUN source is disabled.

The desktop and its isolated benchmark use the same Cargo patch. Remove it
when a compatible upstream version releases the ICE references, cancels
pending discovery and supports sharing host sockets without losing STUN,
TURN or interface selection. Verify both manifests, including the upstream
ICE tests and the desktop socket tests described in
[P2P transports](../../../../../docs/p2p-transports.md).
