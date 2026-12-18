import type { Page } from '@playwright/test';

// Exercise the actual dashboard and native navigation commands as well as the browser-rendered fixtures.
export async function desktopVisits(page: Page) {
  const visits: string[] = [];
  await page.exposeFunction('recordBrowserVisit', (url: string) => visits.push(url));
  await page.evaluate(() => {
    const invoke = Reflect.get(window, 'mapInvoke');
    type BrowserArgs = { request?: { navigate?: boolean; visible?: boolean; url?: string } };
    Reflect.set(window, 'mapInvoke', async (command: string, args?: BrowserArgs) => {
      if (command === 'browser_inspector') return { open: false, mobile: false };
      if (command === 'browser_downloads') return [];
      if (command === 'provider_browser_sync' && args?.request?.navigate && args.request.visible) {
        await Reflect.get(window, 'recordBrowserVisit')(args.request.url);
      }
      return invoke(command, args);
    });
  });
  return visits;
}
