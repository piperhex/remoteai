import { defineConfig } from '@playwright/test';
import base from './playwright.base';

export default defineConfig({
  ...base,
  testMatch: 'remote-gui.pw.ts',
  grep: /remote desktop tools use/,
  outputDir: '../../../.codex-tmp/git-loading-desktop',
  use: { ...base.use, baseURL: 'http://127.0.0.1:1644', actionTimeout: 15_000, trace: 'retain-on-failure' },
  webServer: {
    cwd: '..',
    command: 'npx vite --config scripts/vite.config.ts --host 127.0.0.1 --port 1644 --strictPort',
    url: 'http://127.0.0.1:1644', reuseExistingServer: false,
  },
});
