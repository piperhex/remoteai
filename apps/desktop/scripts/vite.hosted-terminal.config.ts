import { defineConfig, mergeConfig } from 'vite';
import desktop from './vite.config';

const hostPort = Number(process.env.REMOTEAI_HOSTED_SMOKE_PORT || 1508);
export default mergeConfig(desktop, defineConfig({
  cacheDir: '../../.codex-tmp/hosted-terminal-vite-cache',
  optimizeDeps: { entries: ['e2e/hosted-terminal-harness.html'] },
  server: { allowedHosts: ['lan-terminal.test'], proxy: {
    // Preserve the browser's Host and Origin pair so the actual host checks its same-origin policy.
    '/api/v1/hosted-events': { target: `ws://127.0.0.1:${hostPort}`, ws: true, changeOrigin: false },
    '/__codex_switch__/': { target: `http://127.0.0.1:${hostPort}`, changeOrigin: false },
  } },
}));
