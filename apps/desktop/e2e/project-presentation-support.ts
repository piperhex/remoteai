import { expect, type Locator, type Page } from '@playwright/test';
import { resolve } from 'node:path';
import { strFromU8, unzipSync } from 'fflate';

export const fixture = resolve('e2e/fixtures/milestones.pptx');
export const name = '项目进度.pptx';
export const evidence = resolve(process.env.PRESENTATION_SCREENSHOTS || '../../.codex-tmp/presentation-files-evidence');
export const editor = (page: Page) => page.frameLocator('.presentation-editor iframe');
export const reader = (page: Page) => page.frameLocator('.office-preview iframe');
export const save = (page: Page) => page.locator('.presentation-save');
export const title = (page: Page, hasText: string) =>
  editor(page).locator('p.pptxv-para:visible').filter({ hasText }).last();

export async function wheelSlide(surface: Locator, step: 1 | -1) {
  await surface.hover();
  await surface.page().mouse.wheel(0, step * 100);
}

/** Use real touch input across the sandbox boundary, including slide images and the surrounding canvas. */
export async function swipeSlide(surface: Locator, direction: 'left' | 'right', height = 0.5) {
  const page = surface.page();
  const box = (await surface.boundingBox())!;
  const session = await page.context().newCDPSession(page);
  const point = (fraction: number) => ({
    x: box.x + box.width * (direction === 'left' ? 1 - fraction : fraction),
    y: box.y + box.height * height,
  });
  try {
    await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point(.25)] });
    for (const x of [.32, .47, .62, .75]) {
      await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [point(x)] });
    }
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  } finally { await session.detach(); }
}

export async function edit(page: Page, initial: string, text: string) {
  await title(page, initial).dblclick();
  await page.keyboard.press('Control+a');
  await page.keyboard.insertText(text);
  const live = editor(page).locator('[data-inline-editor][contenteditable=true]');
  await expect(live).toContainText(text);
  await expect(live).not.toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
}

export async function start(page: Page) {
  await page.locator('.office-tools .office-edit').click();
  await expect(page.locator('.presentation-editor iframe')).toHaveAttribute('sandbox', 'allow-scripts');
  await expect(save(page)).toBeEnabled({ timeout: 25_000 });
}

export function checkDeck(bytes: Uint8Array, second: string) {
  const entries = unzipSync(bytes);
  expect(strFromU8(entries['ppt/slides/slide1.xml'])).toContain('Milestones');
  expect(strFromU8(entries['ppt/slides/slide2.xml'])).toContain(second);
  expect(Object.keys(entries).some(key => key.startsWith('ppt/media/'))).toBe(true);
}
