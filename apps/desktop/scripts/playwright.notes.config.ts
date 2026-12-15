import { defineConfig } from '@playwright/test';
import discovery from './playwright.mind-map.config';

export default defineConfig({
  ...discovery,
  testMatch: ['notes-*.pw.ts'],
  timeout: 120_000,
  outputDir: '../../../.codex-tmp/notes-tests',
});
