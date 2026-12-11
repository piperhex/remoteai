import { defineConfig } from '@playwright/test';
import loungeConfig from './playwright.lounge.config';

export default defineConfig(loungeConfig, {
  testMatch: ['storage-cleanup.pw.ts', 'remoteai-home.pw.ts'],
  outputDir: '../../../.codex-tmp/storage-cleanup-tests',
  use: { ...loungeConfig.use, baseURL: 'http://127.0.0.1:1548' },
  webServer: [
    { cwd: '..', command: 'npx vite --config scripts/vite.config.ts --host 127.0.0.1 --port 1548 --strictPort --force',
      url: 'http://127.0.0.1:1548/e2e/storage-cleanup-harness.html', reuseExistingServer: false },
    { cwd: '../../web', command: 'npx vite --config scripts/vite.config.ts --host 127.0.0.1 --port 1549 --strictPort --force',
      url: 'http://127.0.0.1:1549/web/', reuseExistingServer: false },
  ],
});
