import { defineConfig, mergeConfig } from 'vite';
import base from './vite.config';

export default mergeConfig(base, defineConfig({
  cacheDir: '../../.codex-tmp/cli-gui-vite-cache',
  // Discover every fixture before the suite starts. Late optimization would reload other workers mid-turn.
  optimizeDeps: { entries: ['e2e/cli-*-harness.html', 'e2e/computer-use-admin-harness.html'] },
  // Browser fixtures never consume Rust build outputs. Watching those trees can
  // stall initial page requests while a local Cargo target directory is scanned.
  server: { hmr: false, watch: { ignored: ['**/src-tauri/**', '**/.codex-tmp/**', '**/.worktrees/**'] } },
}));
