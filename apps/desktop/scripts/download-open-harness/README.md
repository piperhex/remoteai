# Download open performance check

This fixture uses the production desktop download actions in a real Windows WebView2 window.
It compares the former 256 KiB Base64/JavaScript verification pipeline with 4 MiB binary writes,
then repeats the reveal action to confirm that the prepared local file is reused without copying
or hashing its contents. The fixture reveals harmless `.bin` files in Explorer; it does not execute installers.

1. Run the desktop Vite server on port 1554:
   `npx vite --config scripts/vite.config.ts --port 1554 --host 127.0.0.1` from `apps/desktop`.
2. Build the native tests with the normal repository debug-symbol settings:
   `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --test codex_switch_lib_tests download_files::`.
3. Pass the resulting native test executable to
   `node apps/desktop/scripts/download-open-harness/verify.mjs <test-executable>` from the repository root.

The script verifies the real IPC requests (768 legacy writes, 48 binary writes, and zero writes on reuse)
and captures the local and remote download interfaces. Results, screenshots and logs are written to
`.codex-tmp/download-open-performance/`. Measurements include Explorer handoff, not installer startup.
The synthetic file is already downloaded and verified before timing begins.

Frontend regression coverage is in `src/downloads/openDownload.test.ts` and `e2e/download-reveal.pw.ts`.
Native tests cover incomplete writes, size bounds, managed IDs, metadata invalidation and temporary-file cleanup.
