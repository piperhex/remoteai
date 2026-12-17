import { defineConfig } from '@playwright/test';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';

const desktop = 'http://127.0.0.1:15924';
const web = 'http://127.0.0.1:15925/web/';
const vite = process.env.WORKBOOK_PRODUCTION === '1' ? 'npx vite preview' : 'npx vite';
export default defineConfig({
  testDir: '../e2e',
  tsconfig: '../tsconfig.tests.json',
  testMatch: ['workbooks-*.pw.ts'],
  timeout: 125_000,
  workers: 1,
  use: { baseURL: desktop, launchOptions: testBrowserLaunchOptions(), locale: 'zh-CN',
    viewport: { width: 1440, height: 940 }, screenshot: 'only-on-failure', actionTimeout: 16_000 },
  outputDir: '../../../.codex-tmp/workbooks-tests',
  webServer: [
    { command: vite + ' --config scripts/vite.config.ts --host 127.0.0.1 --port 15924 --strictPort',
      cwd: '..', url: desktop, reuseExistingServer: false },
    { command: vite + ' --config scripts/vite.config.ts --host 127.0.0.1 --port 15925 --strictPort',
      cwd: '../../web', url: web, reuseExistingServer: false },
  ],
});
