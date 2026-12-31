import { expect, test, type Locator, type Page } from '@playwright/test';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';
import { pointer } from './library-agent-interactions';
import { navigation, withChat } from './library-reference-host';
import * as notes from './notes-support';
import * as books from './workbooks-support';

test.use({ launchOptions: testBrowserLaunchOptions({ args: ['--blink-settings=caretBrowsingEnabled=true'] }) });

const assistant = { name: 'AI 助手', exact: true };
const bounds = async (node: Locator) => (await node.boundingBox())!;
const gap = async (button: Locator, bar: Locator) => {
  const rect = await bounds(button);
  return Math.round((await bounds(bar)).y - rect.y - rect.height);
};

async function capture(page: Page, name: string) {
  const output = process.env.LIBRARY_SCREENSHOTS;
  if (!output) return;
  await page.mouse.move(2, 2);
  await page.screenshot({ path: output + '/' + name + '.png', animations: 'disabled', caret: 'initial' });
}

async function checkDrag(page: Page, button: Locator, mobile: boolean) {
  const initial = await bounds(button);
  const dialog = page.getByRole('dialog', assistant);
  await pointer(page, button, { touch: mobile, dx: -124, dy: -92 });
  await expect.poll(async () => (await bounds(button)).x).toBeCloseTo(initial.x - 124, 0);
  expect((await bounds(button)).y).toBeCloseTo(initial.y - 92, 0);
  await expect(dialog).toBeHidden();
  const moved = await bounds(button);
  if (mobile) await button.tap();
  else await button.click();
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: '关闭', exact: true }).click();
  await expect.poll(() => button.boundingBox()).toEqual(moved);
  await button.press('Shift+ArrowUp');
  await expect.poll(async () => (await bounds(button)).y).toBeCloseTo(moved.y - 32, 0);
  await button.press('Enter');
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: '关闭', exact: true }).click();
  await expect(button).toBeVisible();
  return bounds(button);
}

for (const mode of ['local', 'remote', 'web', 'phone'] as const) test.describe(mode + ' assistant launcher', () => {
  const mobile = mode === 'phone';
  const viewport = mobile ? { width: 393, height: 852 } : { width: 1360, height: 890 };
  test.use({ hasTouch: true, isMobile: mobile, viewport });
  test('keeps sheet tabs and the desktop horizontal scrollbar clear', async ({ page }) => {
    await withChat(page, mode, false, async () => {
      await navigation(page, mode, '发现').click({ timeout: 35_000 });
      await page.getByRole('button', { name: '表格', exact: true }).click();
      await page.locator('.workbook-page:visible .notes-add').click();
      await books.ready(page, '工作簿1');
      const button = page.getByRole('button', assistant);
      const tabs = books.frame(page).locator('.xve-tabs-row');
      await expect.poll(() => gap(button, tabs)).toBe(mobile ? 16 : 32);
      await capture(page, mode + '-workbooks-default');
      await pointer(page, button, { touch: mobile, dx: -100, dy: 42 });
      await expect.poll(() => gap(button, tabs)).toBe(mobile ? 8 : 24);
      await expect(page.getByRole('dialog', assistant)).toBeHidden();
      await capture(page, mode + '-workbooks-edge');
    });
  });

  test('keeps taps distinct from drags and restores the launcher after closing and resizing', async ({ page }) => {
    await withChat(page, mode, false, async () => {
      await navigation(page, mode, '发现').click({ timeout: 35_000 });
      await notes.entry(page).click();
      const button = page.getByRole('button', assistant);
      await expect(button).toBeVisible({ timeout: 20_000 });
      const nav = page.locator('.mobile-tabbar');
      if (mobile) await expect.poll(() => gap(button, nav)).toBe(16);
      await notes.create(page, notes.name, notes.plan);
      const reading = notes.frame(page).locator('.note-reading');
      await expect(notes.frame(page).locator('.note-statistics-button')).toContainText('17');
      if (mobile) await expect.poll(() => gap(button, reading)).toBe(16);
      await expect(button).toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
      await capture(page, mode + '-notes-default');
      const moved = await checkDrag(page, button, mobile);
      await capture(page, mode + '-notes-moved');
      await page.setViewportSize(mobile ? { width: 340, height: 416 } : { width: 910, height: 550 });
      await expect(button).toBeInViewport({ ratio: 1 });
      await capture(page, mode + '-notes-short');
      await page.setViewportSize(viewport);
      await expect.poll(() => button.boundingBox()).toEqual(moved);
      if (mobile) {
        await notes.back(page);
        await expect.poll(() => gap(button, page.locator('.notes-library footer'))).toBe(16);
        await capture(page, mode + '-notes-list');
        await notes.rows(page).first().tap();
        await expect.poll(() => button.boundingBox()).toEqual(moved);
      }
      await pointer(page, button, { touch: mobile, dx: -moved.x - 12, dy: -moved.y - 12 });
      const top = await page.evaluate(() => document.querySelector('.window-titlebar')?.getBoundingClientRect().bottom);
      await expect.poll(() => button.boundingBox()).toEqual({ ...moved, x: 8, y: (top ?? 0) + 8 });
      await expect(page.getByRole('dialog', assistant)).toBeHidden();
      await capture(page, mode + '-notes-edge');
      await pointer(page, button, { touch: mobile, dx: 2, dy: 2 });
      await expect(page.getByRole('dialog', assistant)).toBeVisible();
    });
  });
});
