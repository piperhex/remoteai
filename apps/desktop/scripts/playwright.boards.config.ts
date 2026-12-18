import { defineConfig } from '@playwright/test';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';

const desktop = 'http://127.0.0.1:15482';
const web = 'http://127.0.0.1:15483/web/';
export default defineConfig({
  testDir: '../e2e',
  tsconfig: '../tsconfig.tests.json',
  testMatch: ['boards-*.pw.ts'],
  timeout: 120_000, workers: 1, outputDir: '../../../.codex-tmp/boards-tests',
  use: { baseURL: desktop, launchOptions: testBrowserLaunchOptions(), locale: 'zh-CN',
    viewport: { width: 1440, height: 940 }, screenshot: 'only-on-failure' },
  webServer: [
    { command: 'npx vite --config scripts/vite.config.ts --host 127.0.0.1 --port 15482 --strictPort',
      cwd: '..', url: desktop, reuseExistingServer: !process.env.CI },
    { command: 'npx vite --config scripts/vite.config.ts --host 127.0.0.1 --port 15483 --strictPort',
      cwd: '../../web', url: web, reuseExistingServer: !process.env.CI },
  ],
});
