import { expect, type Page } from '@playwright/test';
import { enterDiscovery } from './mind-map-support';
import { Directory, startLibrary, type Options } from './replica-support';

export type Mode = 'local' | 'remote' | 'web' | 'phone';
export const frame = (page: Page) => page.frameLocator('.workbook-editor');
export const formula = (page: Page) => frame(page).locator('.xfb .xg-field-input');
export const row = (page: Page) => page.locator('.workbook-row');
export const book = (page: Page) => frame(page).locator('xlsx-editor');

type Sheet = { rows: Map<number, Map<number, { value: unknown; formula?: string; styleId?: number }>> };
type Editor = HTMLElement & { workbook: { sheets: Sheet[] }; activeSheet: number };

export async function cells(page: Page, refs: string[]) {
  return book(page).evaluate((element, refs) => {
    const editor = element as Editor;
    const sheet = editor.workbook.sheets[editor.activeSheet];
    return refs.map(address => sheet.rows.get(Number(address.slice(1)) - 1)?.get(address.charCodeAt(0) - 65)?.value);
  }, refs);
}

export async function capture(page: Page, name: string) {
  await expect(page.locator('.adm-toast-mask')).toHaveCount(0);
  const folder = process.env.WORKBOOK_SCREENSHOTS || '../../.codex-tmp/workbooks/screenshots';
  await page.screenshot({ path: folder + '/' + name + '.png', animations: 'disabled', caret: 'initial' });
}

export async function captureDialog(page: Page, name: string) {
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog).not.toHaveClass(/ant-zoom-/);
  await expect(dialog).toHaveCSS('opacity', '1');
  await expect(dialog).toBeInViewport({ ratio: .99 });
  await capture(page, name);
}

export async function start(page: Page, mode: Mode, options: Partial<Omit<Options, 'mode'>> = {}) {
  if (mode === 'phone') await page.setViewportSize({ width: 393, height: 820 });
  return startLibrary('workbooks', page, { mode, cloud: new Directory(), ...options });
}

export const sync = (page: Page) => page.getByRole('button', { name: '同步工作簿列表' }).click();
export { closeLibraryFile as back } from './library-navigation';

export async function visit(page: Page, mode: Mode, name?: string) {
  if (mode === 'phone' || mode === 'web') {
    await page.goto('http://127.0.0.1:15925/web/', { waitUntil: 'domcontentloaded' });
    const nav = mode === 'phone' ? page.getByRole('tab', { name: '发现', exact: true })
      : page.locator('.desktop-sidebar').getByRole('button', { name: '发现', exact: true });
    await nav.click();
  } else await enterDiscovery(page, mode);
  const open = page.getByRole('button', { name: '表格', exact: true });
  await open.scrollIntoViewIfNeeded();
  if (name) await capture(page, name + '-discover');
  await open.click();
  await expect(page.locator('.workbook-add')).toBeEnabled({ timeout: 15000 });
}

export async function ready(page: Page, name: string) {
  await expect(frame(page).locator('.filename')).toHaveText(name + '.xlsx', { timeout: 20_000 });
  await expect(page.locator('.workbook-page')).toHaveAttribute('aria-busy', 'false', { timeout: 20_000 });
  await expect(formula(page)).toBeVisible();
  if (process.env.WORKBOOK_PRODUCTION === '1') {
    const filename = /\/assets\/workbooks\/editor-[a-f\d]{16}\.js$/;
    await expect(frame(page).locator('script[src]')).toHaveAttribute('src', filename);
  }
  const box = await page.locator('.workbook-editor').boundingBox();
  expect(box!.height).toBeGreaterThan(380);
}

export async function select(page: Page, address: string) {
  await book(page).evaluate((node, address) => {
    (node as HTMLElement & { select(address: string): void }).select(address);
  }, address);
}

export async function edit(page: Page, address: string, value: string) {
  await select(page, address);
  await formula(page).click();
  await formula(page).press('Control+a');
  await page.keyboard.insertText(value);
  await expect(formula(page)).toHaveValue(value);
  await formula(page).press('Enter');
}

type Point = { x: number; y: number };
export async function drag(page: Page, from: Point, to: Point, touch: boolean) {
  if (!touch) {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 10 });
    await page.mouse.up();
    return;
  }
  const session = await page.context().newCDPSession(page);
  try {
    await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [from] });
    for (let step = 1; step <= 6; step++) {
      const x = from.x + (to.x - from.x) * step / 6;
      const y = from.y + (to.y - from.y) * step / 6;
      await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y }] });
    }
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  } finally { await session.detach(); }
}
