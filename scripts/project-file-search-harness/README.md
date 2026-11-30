# Filename search verification

This JSON-line adapter compiles the production Rust filename scanner and its filesystem tests.
It substitutes only the error and display-path adapters; it does not replace a packaged Tauri or
remote-network test. The browser regression uses local, remote, and Web application components
connected to this scanner through a local test adapter.

From the repository root:

```powershell
cargo test --manifest-path scripts/project-file-search-harness/Cargo.toml
cargo clippy --manifest-path scripts/project-file-search-harness/Cargo.toml --all-targets -- -D warnings
cargo build --release --manifest-path scripts/project-file-search-harness/Cargo.toml
node scripts/project-file-search-harness/measure.mjs F:/projects/remoteai "Remote AI_2.4.5_x64_en-US.msi"
```

The measurement reports latency to the first visible match, along with each continuation page's
duration. Dependencies and caches may still be scanned afterward. Every new query starts a fresh
filesystem scan so newly built files are discoverable.
