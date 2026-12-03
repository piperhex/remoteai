import { expect, test } from '@playwright/test';
import { dockTabAtEnd, verifyBrowserTabSorting, verifyBrowserTabSortOverflow, verifyBrowserTabMotion }
  from '../../../shared/testing/browserTabSorting.mts';

test.use({ video: { mode: 'on', size: { width: 1440, height: 800 } } });

for (const mode of ['local', 'remote']) {
  for (const enlarged of [false, true]) {
    test(`${mode} tab sorting ${enlarged ? 'dark narrow enlarged' : 'light wide'}`, async ({ page }, info) => {
      await page.setViewportSize({ width: enlarged ? 1000 : 1440, height: 800 });
      await verifyBrowserTabSorting(page, info,
        `/e2e/browser-bookmarks-harness.html?mode=${mode}${enlarged ? '&dark=1&font=20' : ''}`);
    });
  }
  test(`${mode} overflowing tab sorting`, async ({ page }, info) => {
    await page.setViewportSize({ width: 900, height: 800 });
    await verifyBrowserTabSortOverflow(page, info, `/e2e/browser-bookmarks-harness.html?mode=${mode}`);
  });
}

test('local tab follows pointer, slides neighbors and supports touch', async ({ page }, info) => {
  await page.setViewportSize({ width: 1440, height: 800 });
  await verifyBrowserTabMotion(page, info, '/e2e/browser-bookmarks-harness.html?mode=local');
});

test('application titlebar sorts portalled browser tabs and keeps page contents', async ({ page }, info) => {
  await page.setViewportSize({ width: 1100, height: 800 });
  await page.addInitScript(() => {
    localStorage.setItem('codex-switch:language', 'en');
    localStorage.setItem('codex-switch:navigation-style', 'sidebar');
  });
  await page.route('https://fonts.googleapis.com/**', route => route.abort());
  await page.context().route('**/titlebar-sort/*', route => route.fulfill({ contentType: 'text/html; charset=utf-8',
    body: `<title>${decodeURIComponent(new URL(route.request().url()).pathname.split('/').at(-1)!)}</title>
      <input aria-label="draft">` }));
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.locator('.sidebar-tabs').getByRole('button', { name: 'Browser', exact: true }).click();
  const titlebar = page.locator('.browser-tabstrip-host');
  const browser = page.locator('.browser-main-page');
  const tabs = titlebar.getByRole('tab');
  for (const name of ['WMS', 'Remote AI', 'Help']) {
    if (name !== 'WMS') await titlebar.getByRole('button', { name: 'New tab', exact: true }).click();
    const address = browser.getByRole('combobox');
    await address.fill(new URL(`/titlebar-sort/${encodeURIComponent(name)}`, page.url()).href);
    await address.press('Enter');
    await browser.locator('.pm-browser-page:visible iframe').contentFrame().getByRole('textbox').fill(name);
  }
  const source = await tabs.last().boundingBox(), target = await tabs.first().boundingBox();
  if (!source || !target) throw new Error('Missing titlebar tabs');
  await page.mouse.move(source.x + 40, source.y + source.height / 2); await page.mouse.down();
  await page.mouse.move(target.x + 20, target.y + target.height / 2, { steps: 12 });
  await page.screenshot({ path: info.outputPath('desktop-titlebar-dragging.png') });
  await page.mouse.up();
  await expect(tabs).toHaveText(['Help', 'WMS', 'Remote AI']);
  await expect(browser.locator('.pm-browser-page:visible iframe').contentFrame().getByRole('textbox'))
    .toHaveValue('Help');
  await page.screenshot({ path: info.outputPath('desktop-titlebar-sorted.png'), animations: 'disabled' });
  await tabs.first().hover();
  await page.mouse.down();
  await page.mouse.move(430, 215, { steps: 12 });
  const opened = page.waitForEvent('popup');
  await page.mouse.up();
  const popup = await opened;
  await expect(popup.getByRole('tab')).toHaveText('Help');
  await expect(popup.frameLocator('iframe[data-browser-frame]').getByRole('textbox')).toHaveValue('Help');
  await dockTabAtEnd(page, popup, titlebar.locator('.pm-browser-titlebar'));
  await expect(tabs).toHaveText(['WMS', 'Remote AI', 'Help']);
  await expect.poll(() => popup.isClosed()).toBe(true);
});
