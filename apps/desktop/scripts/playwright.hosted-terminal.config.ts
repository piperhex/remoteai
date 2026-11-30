import { defineConfig } from '@playwright/test';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';

const port = 1507;
export default defineConfig({
  testDir: '../e2e', testMatch: 'hosted-terminal.pw.ts', workers: 1, timeout: 60_000,
  outputDir: '../../../.codex-tmp/lan-parity/terminal-screenshots',
  use: {
    baseURL: `http://lan-terminal.test:${port}`, locale: 'zh-CN', headless: true,
    launchOptions: testBrowserLaunchOptions({ args: ['--host-resolver-rules=MAP lan-terminal.test 127.0.0.1'] }),
  },
  webServer: { cwd: '..',
    command: `npx vite --config scripts/vite.hosted-terminal.config.ts --host 127.0.0.1 --port ${port} --strictPort`,
    url: `http://127.0.0.1:${port}/e2e/hosted-terminal-harness.html`, timeout: 120_000, reuseExistingServer: false },
});
