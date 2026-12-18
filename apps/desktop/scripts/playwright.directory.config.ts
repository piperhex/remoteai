import { defineConfig } from '@playwright/test';
import base from './playwright.base';

export default defineConfig(base, {
  testMatch: ['directory-sync.pw.ts', 'project-directory.pw.ts'], timeout: 90_000,
  outputDir: '../../../.codex-tmp/directory-sync/playwright',
  use: { ...base.use, baseURL: 'http://127.0.0.1:1578' },
  webServer: { cwd: '..', timeout: 120_000,
    command: 'node ../../node_modules/vite/bin/vite.js --config scripts/vite.cli-gui.config.ts'
      + ' --host 127.0.0.1 --port 1578',
    url: 'http://127.0.0.1:1578', reuseExistingServer: false },
});
