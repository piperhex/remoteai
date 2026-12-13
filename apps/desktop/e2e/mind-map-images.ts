import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, type Locator, type Page } from '@playwright/test';
import type { AttachmentBroker } from './lounge-attachments-support';
import { cloudStorage, editor, enter, preferences, screenshot, startWeb } from './mind-map-support';

export const imageFile = {
  name: 'discovery.png', mimeType: 'image/png',
  buffer: readFileSync(new URL('../../../docs/assets/remoteai-discovery.png', import.meta.url)),
};
export const imageHash = createHash('sha256').update(imageFile.buffer).digest('hex');
export const fullWidth = imageFile.buffer.readUInt32BE(16);

export async function sendPhoto(page: Page, broker: AttachmentBroker) {
  const storage = cloudStorage();
  await broker.install(page.context());
  await preferences(page, 14, false);
  await startWeb(page, storage, true);
  const map = await enter(page, 'web');
  await map.locator('#templates [data-layout=right]').click();
  await map.locator('.me-main .me-tpc').first().click();
  await attachImage(page);
  await expect(map.locator('#status')).toHaveText('已同步');
  return storage;
}

export async function attachImage(page: Page, file = imageFile) {
  const map = editor(page);
  const [picker] = await Promise.all([page.waitForEvent('filechooser'), map.locator('#attach').click()]);
  await picker.setFiles(file);
  await expect(map.locator('.me-tpc > img').first()).toBeVisible();
  await expect(map.locator('footer')).toBeHidden();
}

export async function imagePoint(image: Locator) {
  const box = (await image.boundingBox())!;
  return { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
}

export async function showOriginal(page: Page, image: Locator, touch = false) {
  const { x, y } = await imagePoint(image);
  if (touch) {
    await page.touchscreen.tap(x, y);
    await page.touchscreen.tap(x, y);
  } else await page.mouse.dblclick(x, y);
  await expect(page.locator('.cs-image-viewer')).toBeVisible();
  await expect(editor(page).locator('#input-box')).toHaveCount(0);
}

export function naturalWidth(image: Locator) {
  return image.evaluate((img: HTMLImageElement) => img.naturalWidth);
}

export async function zoomPhoto(page: Page) {
  const full = page.locator('.cs-image-stage img');
  await expect.poll(() => naturalWidth(full), { timeout: 20_000 }).toBe(fullWidth);
  await expect(page.locator('.cs-image-stage')).toHaveCSS('touch-action', 'none');
  await page.locator('.cs-image-stage').tap({ trial: true });
  const session = await page.context().newCDPSession(page);
  const points = (distance: number) => [-1, 1].map((sign, id) => ({ x: 196 + sign * distance, y: 405, id }));
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', touchPoints: ReturnType<typeof points>) =>
    session.send('Input.dispatchTouchEvent', { type, touchPoints });
  try {
    await touch('touchStart', points(45));
    await touch('touchMove', points(90));
    await touch('touchEnd', []);
    await expect(full).toHaveCSS('transform', /matrix\(2,/);
    await page.touchscreen.tap(196, 405);
    await expect(full).toBeVisible();
    await touch('touchStart', [{ x: 155, y: 400, id: 0 }]);
    await touch('touchMove', [{ x: 232, y: 365, id: 0 }]);
    await touch('touchEnd', []);
  } finally {
    await session.detach();
  }
  await expect(full).toHaveCSS('transform', /77, -35\)/);
  // Allow the post-pinch tap guard to expire before deliberately closing the preview.
  await page.waitForTimeout(1050);
}

export async function downloadPhoto(page: Page) {
  const [download] = await Promise.all([page.waitForEvent('download'), page.locator('.cs-image-download').click()]);
  const saved = readFileSync(await download.path());
  expect(createHash('sha256').update(saved).digest('hex')).toBe(imageHash);
  await expect(page.locator('.cs-image-viewer')).toBeVisible();
}

export async function checkOriginal(page: Page, label: string) {
  const full = page.locator('.cs-image-stage img');
  await expect.poll(() => naturalWidth(full), { timeout: 20_000 }).toBe(fullWidth);
  const hash = await full.evaluate(async (image: HTMLImageElement) => {
    const bytes = Uint8Array.from(atob(image.src.split(',')[1]), ch => ch.charCodeAt(0));
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
  });
  expect(hash).toBe(imageHash);
  await screenshot(page, label + '-preview');
  const viewer = page.locator('.cs-image-viewer');
  if (await viewer.getAttribute('data-tap-to-close')) {
    await expect(viewer.locator('.cs-image-toolbar')).toHaveCount(0);
    await viewer.locator('.cs-image-stage').tap();
  } else await page.locator('.cs-image-close').click();
  await expect(page.locator('.cs-image-viewer')).toHaveCount(0);
}

export async function verifyImage(page: Page, label: string, original: boolean) {
  const map = editor(page);
  const node = map.locator('.me-main .me-tpc').first();
  await node.click();
  await attachImage(page);
  const image = node.locator('img');
  await expect.poll(() => naturalWidth(image)).toBe(original ? fullWidth : 288);
  const { x, y } = await imagePoint(image);
  await page.mouse.click(x, y);
  await expect(node).toHaveClass(/selected/);
  await expect(map.locator('footer')).toBeHidden();
  await expect(page.locator('.cs-image-viewer')).toHaveCount(0);
  await screenshot(page, label + '-selected');
  // Start a separate gesture after the single-click assertion.
  await page.waitForTimeout(320);
  await showOriginal(page, image);
  await checkOriginal(page, label);
  await expect(node).toHaveClass(/selected/);
  await expect(map.locator('footer .file')).toHaveCount(0);
  await page.keyboard.press('F2');
  await expect(map.locator('#input-box')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(map.locator('#input-box')).toHaveCount(0);
}
