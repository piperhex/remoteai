import { defineConfig } from '@playwright/test';
import base from './playwright.base';

export default defineConfig({ ...base, testMatch: 'browser-page-menu.pw.ts',
  outputDir: '../../../.codex-tmp/browser-page-menu-playwright',
  use: { ...base.use, baseURL: 'http://127.0.0.1:1603' },
  webServer: { cwd: '..',
    command: 'npx vite --config scripts/vite.browser-page-menu.config.ts --host 127.0.0.1 --port 1603 --strictPort',
    url: 'http://127.0.0.1:1603', reuseExistingServer: false },
});
