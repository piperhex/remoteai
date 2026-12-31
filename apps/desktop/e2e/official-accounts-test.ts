import { test as base } from '@playwright/test';

export { expect, type Page, type TestInfo } from '@playwright/test';

// These account fixtures use local catalogs and a mocked installer manifest. Keep the
// public update stream out of every run, including the legacy manifest fallback test.
export const test = base.extend({
  page: async ({ page, baseURL }, use) => {
    const origin = new URL(baseURL!).origin;
    await page.route('**/*', route => new URL(route.request().url()).origin === origin
      ? route.continue() : route.abort());
    await page.routeWebSocket('**/api/v1/client-updates', socket => socket.close());
    await use(page);
  },
});
