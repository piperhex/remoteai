import { defineConfig } from '@playwright/test';
import http from './playwright.clipboard-http.config';

export default defineConfig({
  ...http,
  metadata: { webURL: process.env.COMPOSER_TEST_WEB_URL ?? 'http://127.0.0.1:1558/web/' },
  testMatch: ['composer-context-menu.pw.ts', 'terminal-clipboard.pw.ts', 'image-preview-copy.pw.ts',
    'project-browser-selection.pw.ts'],
  outputDir: '../../../.codex-tmp/lan-parity/clipboard/regression-results',
  use: { ...http.use, baseURL: 'http://127.0.0.1:1557' },
});
