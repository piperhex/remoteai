import { defineConfig } from '@playwright/test';
import base from './playwright.base';

export default defineConfig({
  ...base,
  testMatch: ['cli-*.pw.ts', 'codex-install-progress.pw.ts'], timeout: 120_000,
  outputDir: '../../../.codex-tmp/cli-gui-playwright',
  use: { ...base.use, baseURL: 'http://127.0.0.1:1496', trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  webServer: { cwd: '..', command: 'npx vite --config scripts/vite.cli-gui.config.ts --host 127.0.0.1 --port 1496',
    url: 'http://127.0.0.1:1496', reuseExistingServer: false, timeout: 120_000 },
});
