import { defineConfig } from '@playwright/test';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';

const desktop = 'http://127.0.0.1:17492';
const web = 'http://127.0.0.1:17493/web/';
const server = (cwd: string, url: string) => ({
  command: 'npx vite --config scripts/vite.config.ts --host 127.0.0.1 --port ' + new URL(url).port + ' --strictPort',
  cwd, url, reuseExistingServer: false,
});

export default defineConfig({
  testDir: '../e2e', testMatch: ['mailbox-*.pw.ts'],
  timeout: 90_000, workers: 1, outputDir: '../../../.codex-tmp/mailbox-tests',
  use: { baseURL: desktop, launchOptions: testBrowserLaunchOptions(), locale: 'zh-CN',
    screenshot: 'only-on-failure' },
  webServer: [server('..', desktop), server('../../web', web)],
});
