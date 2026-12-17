import { defineConfig } from '@playwright/test';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';

export default defineConfig({
  testDir: '../e2e', testMatch: ['download-reveal.pw.ts', 'download-preview.pw.ts', 'download-workspace.pw.ts'],
  workers: 1, timeout: 90_000,
  outputDir: '../../../.codex-tmp/native-download-playwright',
  use: { baseURL: 'http://127.0.0.1:1556', headless: true, locale: 'zh-CN',
    launchOptions: testBrowserLaunchOptions() },
  webServer: { cwd: '..',
    command: 'npx vite --config scripts/vite.config.ts --host 127.0.0.1 --port 1556 --strictPort',
    url: 'http://127.0.0.1:1556', reuseExistingServer: false, timeout: 120_000 },
});
