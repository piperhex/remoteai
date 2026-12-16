import { expect, type Page } from '@playwright/test';
import { enterDiscovery } from './mind-map-support';
import { startLibrary, type Mode, type Options } from './replica-support';
import type { BoardRecord } from '../../../shared/boards/library';

export const title = (page: Page) => page.locator('.boards-name');
export const rows = (page: Page) => page.locator('.boards-row');
export const editor = (page: Page) => page.frameLocator('.boards-editor');
export const back = (page: Page) => page.getByRole('button', { name: '返回画板列表' }).click();
export const sync = (page: Page) => page.getByRole('button', { name: '同步画板列表' }).click();
export const entry = (page: Page) => page.getByRole('button', { name: '画板', exact: true });
export const start = (page: Page, options: Options) => startLibrary('boards', page, options);
export const canvasName = '春日露营计划';

export async function capture(page: Page, name: string) {
  await expect(page.locator('.adm-toast-mask')).toHaveCount(0);
  await page.screenshot({ path: '../../.codex-tmp/boards/screenshots/' + name + '.png', animations: 'disabled' });
}

export async function visit(page: Page, mode: Mode, screenshot?: string) {
  await enterDiscovery(page, mode, 'http://127.0.0.1:15483/web/');
  await entry(page).scrollIntoViewIfNeeded();
  if (screenshot) await capture(page, screenshot);
  await entry(page).click();
  await expect(page.locator('.boards-heading button:enabled[aria-label="新建画板"]')).toBeVisible({ timeout: 15_000 });
}

export async function ready(page: Page) {
  await expect(editor(page).locator('canvas.interactive')).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('.boards-loading')).toHaveCount(0, { timeout: 15_000 });
}

export async function create(page: Page, name = canvasName) {
  await page.locator('.boards-heading button[aria-label="新建画板"]').click();
  await title(page).fill(name);
  await ready(page);
}

export async function draw(page: Page, tool = 'rectangle', offset = 0) {
  await page.bringToFront();
  const board = editor(page);
  const canvas = board.locator('canvas.interactive');
  const button = board.locator('label:has([data-testid="toolbar-' + tool + '"])').first();
  await button.click();
  await expect(button.locator('input')).toBeChecked();
  const box = (await canvas.boundingBox())!;
  const x = Math.round(box.width * .35 + offset);
  const y = Math.round(box.height * .35 + offset);
  await canvas.hover({ position: { x, y } });
  await page.mouse.down();
  const endX = box.x + x + Math.round(box.width * .24);
  const endY = box.y + y + Math.round(box.height * .22);
  await page.mouse.move(endX, endY, { steps: 12 });
  await page.mouse.up();
}

export async function records(page: Page): Promise<BoardRecord[]> {
  return page.evaluate(() => new Promise<BoardRecord[]>((resolve, reject) => {
    const open = indexedDB.open('remoteai-boards');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const query = db.transaction('replicas').objectStore('replicas').getAll();
      query.onerror = () => reject(query.error);
      query.onsuccess = () => { db.close(); resolve(query.result); };
    };
  }));
}

export async function elements(page: Page, name = canvasName) {
  for (const row of await records(page)) {
    const copy = row.draft ?? row.outgoing?.copy ?? row.copy;
    if (copy?.title === name) return JSON.parse(copy.scene).elements.map((item: { type: string }) => item.type);
  }
  return [];
}
