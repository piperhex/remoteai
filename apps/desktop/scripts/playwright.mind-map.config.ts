import { defineConfig } from '@playwright/test';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';

const desktop = 'http://127.0.0.1:1492';
const web = 'http://127.0.0.1:1493/web/';
export default defineConfig({
  tsconfig: '../tsconfig.tests.json',
  testDir: '../e2e',
  testMatch: ['mind-map-*.pw.ts'],
  timeout: 90_000, workers: 1, outputDir: '../../../.codex-tmp/mind-map-tests',
  use: { baseURL: desktop, launchOptions: testBrowserLaunchOptions(), locale: 'zh-CN',
    viewport: { width: 1440, height: 940 }, screenshot: 'only-on-failure' },
  webServer: [
    { command: 'npx vite --config scripts/vite.config.ts --host 127.0.0.1 --port 1492 --strictPort',
      cwd: '..', url: desktop, reuseExistingServer: !process.env.CI },
    { command: 'npx vite --config scripts/vite.config.ts --host 127.0.0.1 --port 1493 --strictPort',
      cwd: '../../web', url: web, reuseExistingServer: !process.env.CI },
  ],
});
