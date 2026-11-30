import { defineConfig } from '@playwright/test';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';

const port = 1593;
export default defineConfig({
  testDir: '../e2e', testMatch: 'terminal-paths.pw.ts', workers: 1, timeout: 60_000,
  outputDir: '../../../.codex-tmp/terminal-paths',
  use: { baseURL: `http://127.0.0.1:${port}`, launchOptions: testBrowserLaunchOptions(), locale: 'zh-CN' },
  webServer: { cwd: '..', command: `npx vite --config scripts/vite.terminal.config.ts --host 127.0.0.1 --port ${port} --strictPort`,
    url: `http://127.0.0.1:${port}`, reuseExistingServer: false, timeout: 120_000 },
});
