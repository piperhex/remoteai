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
- The ephemeral configuration accepts per-agent IP exclusions for Agent Hub chat.
  Host candidate allocation and mapped candidate checks are independent. Filtered
  agents may contact STUN from a hidden adapter and advertise an allowed mapping
  in the selected family. They redact hidden related addresses and ports. The
  unfiltered path keeps its wildcard STUN binding. `util/mod.rs` checks the
  source, response type and transaction before using a binding response.
- `agent/agent_internal.rs` checks candidate pairs and incoming traffic to keep
  a hidden host from being used for LAN traffic via its discovery socket, or a
  private host from bypassing a public IP exclusion. Desktop socket tests cover
  both families, blocked mappings, and discovery with every host excluded.

The desktop and its isolated benchmark use the same Cargo patch. Remove it
when a compatible upstream version releases the ICE references, cancels
pending discovery and supports sharing host sockets without losing STUN,
TURN or interface selection. Verify both manifests, including the upstream
ICE tests and the desktop socket tests described in
[P2P transports](../../../../../docs/p2p-transports.md).
