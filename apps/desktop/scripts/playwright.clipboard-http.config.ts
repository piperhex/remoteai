import { networkInterfaces } from 'node:os';
import { defineConfig } from '@playwright/test';
import base from './playwright.base';

// Use a real HTTP LAN origin: loopback origins expose APIs unavailable to other LAN devices.
const host = process.env.CLIPBOARD_TEST_HOST ?? Object.values(networkInterfaces()).flat()
  .find(address => address?.family === 'IPv4' && !address.internal)?.address ?? 'lan-clipboard.test';

export default defineConfig({
  ...base, testMatch: 'clipboard-http.pw.ts', workers: 1, timeout: 90_000,
  metadata: { webURL: process.env.CLIPBOARD_WEB_URL ?? `http://${host}:1558/web/` },
  outputDir: '../../../.codex-tmp/lan-parity/clipboard/browser-results',
  use: { ...base.use, baseURL: `http://${host}:1557`, viewport: { width: 1280, height: 800 },
    launchOptions: { ...base.use?.launchOptions,
      args: [...base.use?.launchOptions?.args ?? [], '--host-resolver-rules=MAP lan-clipboard.test 127.0.0.1'] } },
  webServer: [
    { cwd: '..', command: 'node ../../node_modules/vite/bin/vite.js --config scripts/vite.clipboard-desktop.config.ts '
        + '--host 0.0.0.0 --port 1557 --strictPort', url: 'http://127.0.0.1:1557', reuseExistingServer: false },
    { cwd: '..', command: 'node ../../node_modules/vite/bin/vite.js --config scripts/vite.clipboard-web.config.ts '
        + '--host 0.0.0.0 --port 1558 --strictPort', url: 'http://127.0.0.1:1558/web/', reuseExistingServer: false },
  ],
});
