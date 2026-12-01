import { defineConfig } from '@playwright/test';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';

export default defineConfig({
  testDir: '../e2e', testMatch: 'lounge-history-removal.pw.ts', workers: 1, timeout: 90_000,
  outputDir: '../../../.codex-tmp/lounge-history-removal-playwright',
  use: { baseURL: 'http://127.0.0.1:1507', launchOptions: testBrowserLaunchOptions(),
    viewport: { width: 1440, height: 900 }, locale: 'zh-CN', screenshot: 'only-on-failure' },
  webServer: [
    { cwd: '..', command: 'npx vite --config scripts/vite.lounge.config.ts --host 127.0.0.1 --port 1507 --strictPort',
      url: 'http://127.0.0.1:1507/e2e/lounge-harness.html', reuseExistingServer: false },
    { cwd: '../../web',
      command: 'npx vite --config scripts/vite.config.ts --host 127.0.0.1 --port 1506 --strictPort',
      url: 'http://127.0.0.1:1506/web/', reuseExistingServer: false },
  ],
});
