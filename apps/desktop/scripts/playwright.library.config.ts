import { defineConfig } from '@playwright/test';
import discovery from './playwright.mind-map.config';

export default defineConfig({
  ...discovery,
  testMatch: ['library-*.pw.ts'],
  timeout: 120_000,
  use: { ...discovery.use, actionTimeout: 14_000 },
  outputDir: '../../../.codex-tmp/library-tests',
});
