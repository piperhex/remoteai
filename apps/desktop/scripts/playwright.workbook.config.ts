import { defineConfig } from '@playwright/test';
import filePreview from './playwright.file-preview.config';

export default defineConfig(filePreview, {
  testMatch: ['project-browser-workbook.pw.ts', 'project-workbook-webview.pw.ts'],
  outputDir: '../../../.codex-tmp/workbook-playwright',
});
