import { defineConfig } from '@playwright/test';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';

export default defineConfig({
  testDir: '../e2e', testMatch: 'antigravity*.pw.ts', workers: 1, timeout: 120_000,
  outputDir: '../../../.codex-tmp/antigravity', reporter: 'list',
  use: { baseURL: 'http://127.0.0.1:1509', locale: 'zh-CN',
    launchOptions: testBrowserLaunchOptions({ args: ['--blink-settings=caretBrowsingEnabled=true'] }),
    viewport: { width: 1440, height: 960 }, screenshot: 'only-on-failure', trace: 'retain-on-failure' },
  webServer: { cwd: '..',
    command: 'npx vite --config scripts/vite.antigravity.config.ts --host 127.0.0.1 --port 1509',
    url: 'http://127.0.0.1:1509', reuseExistingServer: false, timeout: 120_000 },
});
