import { defineConfig } from '@playwright/test';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';

export default defineConfig({
  testDir: '../e2e', testMatch: 'hosted-images.pw.ts', workers: 1, timeout: 60_000,
  outputDir: '../../../.codex-tmp/lan-parity/images-screenshots',
  use: { baseURL: 'http://lan-images.test:1513', locale: 'zh-CN', headless: true,
    launchOptions: testBrowserLaunchOptions({ args: ['--host-resolver-rules=MAP lan-images.test 127.0.0.1'] }) },
  webServer: { cwd: '..',
    command: 'npx vite --config scripts/vite.hosted-images.config.ts --host 127.0.0.1 --port 1513 --strictPort',
    url: 'http://127.0.0.1:1513/e2e/hosted-images-harness.html', timeout: 120_000, reuseExistingServer: false },
});
