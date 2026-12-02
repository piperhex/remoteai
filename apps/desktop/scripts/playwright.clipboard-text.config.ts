import { defineConfig } from '@playwright/test';
import http from './playwright.clipboard-http.config';

export default defineConfig({
  ...http, testMatch: 'clipboard-text-paste.pw.ts',
  metadata: { webURL: 'http://lan-clipboard.test:1570/web/' },
  outputDir: '../../../.codex-tmp/clipboard-text-paste',
  use: { ...http.use, baseURL: 'http://lan-clipboard.test:1569' },
  webServer: [
    { cwd: '..', command: 'node ../../node_modules/vite/bin/vite.js --config scripts/vite.clipboard-desktop.config.ts '
      + '--host 0.0.0.0 --port 1569 --strictPort', url: 'http://127.0.0.1:1569', reuseExistingServer: false },
    { cwd: '..', command: 'node ../../node_modules/vite/bin/vite.js --config scripts/vite.clipboard-web.config.ts '
      + '--host 0.0.0.0 --port 1570 --strictPort', url: 'http://127.0.0.1:1570/web/', reuseExistingServer: false },
  ],
});
