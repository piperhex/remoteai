import { defineConfig } from '@playwright/test';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';

export default defineConfig({
  testDir: '../e2e', testMatch: 'hosted-notifications.pw.ts', workers: 1, timeout: 45_000,
  outputDir: '../../../.codex-tmp/lan-parity/notifications-screenshots',
  use: { baseURL: 'http://lan-notifications.test:1511', locale: 'zh-CN', headless: true,
    launchOptions: testBrowserLaunchOptions({ args: ['--host-resolver-rules=MAP lan-notifications.test 127.0.0.1'] }) },
  webServer: { cwd: '..',
    command: 'npx vite --config scripts/vite.hosted-notifications.config.ts --host 127.0.0.1 --port 1511 --strictPort',
    url: 'http://127.0.0.1:1511/e2e/hosted-notifications-harness.html', timeout: 120_000, reuseExistingServer: false },
});
