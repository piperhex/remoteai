import { defineConfig, mergeConfig } from 'vite';
import base from './vite.config';

export default mergeConfig(base, defineConfig({
  cacheDir: '../../.codex-tmp/cli-gui-vite-cache',
  optimizeDeps: { entries: ['e2e/cli-gui-harness.html'] },
  // Browser fixtures never consume Rust build outputs. Watching those trees can
  // stall initial page requests while a local Cargo target directory is scanned.
  server: { watch: { ignored: ['**/src-tauri/**', '**/.codex-tmp/**', '**/.worktrees/**'] } },
}));
