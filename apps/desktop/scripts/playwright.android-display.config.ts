import { defineConfig } from '@playwright/test';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';

const port = Number(process.env.REMOTEAI_ANDROID_TEST_PORT || 15488);
if (!Number.isInteger(port) || port < 1024 || port >= 65535) throw new Error('Invalid Android test port');
const desktop = 'http://127.0.0.1:' + port;
const web = 'http://127.0.0.1:' + (port + 1) + '/web/';
process.env.REMOTEAI_ANDROID_TEST_WEB = web;
export default defineConfig({
  testDir: '../e2e', tsconfig: '../tsconfig.tests.json',
  testMatch: ['android-display.pw.ts', 'android-display-devices.pw.ts', 'android-display-hosts.pw.ts',
    'android-display-tabs.pw.ts', 'android-display-recovery.pw.ts', 'android-display-packages.pw.ts',
    'android-display-input.pw.ts', 'android-display-keymap.pw.ts', 'android-display-resize.pw.ts',
    'android-display-launcher.pw.ts'],
  timeout: 120_000, workers: 1, outputDir: '../../../.artifacts/android-display/results',
  use: { baseURL: desktop, launchOptions: testBrowserLaunchOptions({
    args: ['--enable-caret-browsing', '--blink-settings=caretBrowsingEnabled=true'],
    ignoreDefaultArgs: ['--hide-scrollbars'],
  }), locale: 'zh-CN', hasTouch: true, screenshot: 'only-on-failure' },
  webServer: [
    { command: 'npx vite --config scripts/vite.config.ts --host 127.0.0.1 --port ' + port + ' --strictPort',
      cwd: '..', url: desktop, reuseExistingServer: !process.env.CI },
    { command: 'npx vite --config scripts/vite.config.ts --host 127.0.0.1 --port ' + (port + 1) + ' --strictPort',
      cwd: '../../web', url: web, reuseExistingServer: !process.env.CI },
  ],
});
