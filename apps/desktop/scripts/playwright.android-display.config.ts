import { defineConfig } from '@playwright/test';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';

const desktop = 'http://127.0.0.1:15488';
const web = 'http://127.0.0.1:15489/web/';
export default defineConfig({
  testDir: '../e2e', tsconfig: '../tsconfig.tests.json',
  testMatch: ['android-display.pw.ts', 'android-display-devices.pw.ts', 'android-display-hosts.pw.ts',
    'android-display-tabs.pw.ts', 'android-display-recovery.pw.ts'],
  timeout: 120_000, workers: 1, outputDir: '../../../.artifacts/android-display/results',
  use: { baseURL: desktop, launchOptions: testBrowserLaunchOptions({
    args: ['--enable-caret-browsing', '--blink-settings=caretBrowsingEnabled=true'],
    ignoreDefaultArgs: ['--hide-scrollbars'],
  }), locale: 'zh-CN', hasTouch: true, screenshot: 'only-on-failure' },
  webServer: [
    { command: 'npx vite --config scripts/vite.config.ts --host 127.0.0.1 --port 15488 --strictPort',
      cwd: '..', url: desktop, reuseExistingServer: !process.env.CI },
    { command: 'npx vite --config scripts/vite.config.ts --host 127.0.0.1 --port 15489 --strictPort',
      cwd: '../../web', url: web, reuseExistingServer: !process.env.CI },
  ],
});
