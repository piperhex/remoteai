import { defineConfig } from '@playwright/test';
import { testBrowserLaunchOptions } from '../../../test-browser.mjs';

export default defineConfig({
  testDir: '.', testMatch: 'playwright.fixture.ts', workers: 1, timeout: 300, retries: 0,
  outputDir: '../../../../.codex-tmp/ci-tests/playwright-fixture-local',
  use: { launchOptions: testBrowserLaunchOptions(), screenshot: 'only-on-failure' },
});
