import { defineConfig } from '@playwright/test';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';

const desktop = 'http://127.0.0.1:15934';
const web = 'http://127.0.0.1:15935/web/';
const vite = 'npx vite --config scripts/vite.config.ts --host 127.0.0.1 --strictPort --port ';
export default defineConfig({
  testDir: '../e2e',
  tsconfig: '../tsconfig.tests.json',
  testMatch: ['totp-*.pw.ts'],
  timeout: 125_000,
  workers: 1,
  use: { baseURL: desktop, launchOptions: testBrowserLaunchOptions(), locale: 'zh-CN',
    viewport: { width: 1440, height: 940 }, screenshot: 'only-on-failure', actionTimeout: 15_000 },
  outputDir: '../../../.codex-tmp/totp-tests',
  webServer: [
    { command: vite + '15934', cwd: '..', url: desktop, reuseExistingServer: false },
    { command: vite + '15935', cwd: '../../web', url: web, reuseExistingServer: false },
  ],
});
