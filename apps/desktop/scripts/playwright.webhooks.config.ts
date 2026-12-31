import { defineConfig } from '@playwright/test';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';

const desktop = 'http://127.0.0.1:15647';
const web = 'http://127.0.0.1:15648/web/';
export default defineConfig({
  testDir: '../e2e',
  tsconfig: '../tsconfig.tests.json',
  testMatch: ['webhooks.pw.ts', 'webhooks-account.pw.ts', 'webhooks-targets.pw.ts', 'webhooks-content.pw.ts',
    'webhooks-preview.pw.ts', 'webhooks-phone.pw.ts', 'webhooks-batch.pw.ts', 'webhooks-index.pw.ts'],
  timeout: 150_000,
  workers: 1,
  outputDir: '../../../.artifacts/webhooks/results',
  use: {
    baseURL: desktop, locale: 'zh-CN', viewport: { width: 1410, height: 900 }, screenshot: 'only-on-failure',
    actionTimeout: 25_000,
    launchOptions: testBrowserLaunchOptions({
      args: ['--enable-caret-browsing', '--blink-settings=caretBrowsingEnabled=true'],
      ignoreDefaultArgs: ['--hide-scrollbars'],
    }),
  },
  webServer: [
    { command: 'npx vite --config scripts/vite.config.ts --host 127.0.0.1 --port 15647 --strictPort',
      cwd: '..', url: desktop, timeout: 120_000, reuseExistingServer: !process.env.CI },
    { command: 'npx vite --config scripts/vite.config.ts --host 127.0.0.1 --port 15648 --strictPort',
      cwd: '../../web', url: web, timeout: 120_000, reuseExistingServer: !process.env.CI },
  ],
});
