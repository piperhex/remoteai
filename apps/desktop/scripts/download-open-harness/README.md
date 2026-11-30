# Native download verification

This fixture downloads through the production Rust destination in a real WebView2 window.
Local legacy RPC and encrypted remote bulk transfers both write to persistent files. The driver
checks the file exists before the first reveal, verifies every reveal uses one IPC call with zero
writes, restarts the native process and confirms the same file path is reused. It also migrates an
old IndexedDB record and checks that its cached chunks are removed after publication.

1. Start Vite on 1554 from apps/desktop:
   npx vite --config scripts/vite.config.ts --port 1554 --host 127.0.0.1
2. Build codex_switch_lib_tests with the normal repository debug-symbol settings.
3. Run node apps/desktop/scripts/download-open-harness/verify.mjs <test-executable>.

Results and local/remote screenshots are written to .codex-tmp/download-open-performance/.
Only harmless .bin files are revealed in Explorer. No installer is executed.
The isolated app identifier is dev.codex.switch.download-open-test.
