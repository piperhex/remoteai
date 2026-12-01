import { defineConfig } from '@playwright/test';
import base from './playwright.browser-bookmarks.config';

export default defineConfig(base, {
  testMatch: 'browser-tab-sorting.pw.ts', outputDir: '../../../.codex-tmp/browser-tab-sorting-desktop',
});
