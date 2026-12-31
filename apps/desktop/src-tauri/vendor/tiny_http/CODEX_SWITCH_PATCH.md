# TCP handoff for Responses WebSockets

This directory contains the library, Cargo manifest, README and licenses from the
[tiny_http 0.12.0 crate](https://crates.io/crates/tiny_http/0.12.0).
Its original SHA-256 is `389915df6413a2e74fb181895f933386023c71110878cd0825588928e64cdc82`.
The upstream licenses are MIT and Apache-2.0.

The upstream `Request::upgrade` erases the reader and writer behind one blocking
`ReadWrite`. A locked blocking read would hold up replies on that connection.
`Request::upgrade_tcp` lets the proxy use tokio-tungstenite for both directions.

- `src/client.rs`, `src/util/sequential.rs` and `src/util/refined_tcp_stream.rs`
  capture a plain TCP handle and buffered bytes at the end of the HTTP headers.
  The extra handle is restricted to upgrades. TLS and Unix sockets keep their existing behavior.
- `src/request.rs` exposes that handle with any read-ahead bytes and the original
  upgrade guard. Keeping the guard alive protects the socket from shutdown by
  the HTTP reader and writer. The regular upgrade path still writes the handshake.
- `src/connection.rs`, `src/util/mod.rs` and `src/lib.rs` remove unused imports and
  express the existing Send and Sync check as a compile-time assertion for path builds.

Remove the patch when an upstream release supports a full-duplex upgrade with read-ahead
and cancellation. Verify the handoff and real-time interruption tests in
`src/local_proxy/tests/responses_ws` on the replacement.
