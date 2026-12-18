import { defineConfig } from '@playwright/test';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';

const desktop = 'http://127.0.0.1:16473';
export default defineConfig({
  tsconfig: '../tsconfig.tests.json',
  testDir: '../e2e',
  testMatch: ['desktop-open.pw.ts'],
  timeout: 100_000, workers: 1, outputDir: '../../../.codex-tmp/desktop-open-tests',
  expect: { timeout: 15_000 },
  use: { baseURL: desktop, locale: 'zh-CN',
    launchOptions: testBrowserLaunchOptions({ ignoreDefaultArgs: ['--hide-scrollbars'] }),
    viewport: { width: 1360, height: 920 }, screenshot: 'only-on-failure' },
  webServer: [
    { command: 'npx vite --config scripts/vite.config.ts --host 127.0.0.1 --port 16473 --strictPort',
      cwd: '..', url: desktop, reuseExistingServer: !process.env.CI },
    { command: 'npx vite --config scripts/vite.config.ts --host 127.0.0.1 --port 16474 --strictPort',
      cwd: '../../web', url: 'http://127.0.0.1:16474/web/', reuseExistingServer: !process.env.CI },
  ],
});
