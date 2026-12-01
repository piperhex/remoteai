import { defineConfig } from '@playwright/test';
import chatConfig from './playwright.base';

export default defineConfig({
  ...chatConfig,
  testMatch: ['image-preview-annotation.pw.ts', 'browser-annotation.pw.ts'],
  outputDir: '../../../.codex-tmp/browser-annotation-playwright',
  use: { ...chatConfig.use, baseURL: 'http://127.0.0.1:1597' },
  webServer: {
    cwd: '..',
    command: 'npx vite --config scripts/vite.config.ts --host 127.0.0.1 --port 1597 --strictPort',
    url: 'http://127.0.0.1:1597', reuseExistingServer: false,
  },
});
