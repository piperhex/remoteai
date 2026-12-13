import { expect, test, webkit, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { AttachmentBroker } from './lounge-attachments-support';
import { dragCenter } from './mind-map-pan';
import { captures, cloudStorage, enter, logicSheet, preferences, pressAndHold,
  screenshot, startDesktop, startWeb } from './mind-map-support';
import { attachImage, checkOriginal, downloadPhoto, fullWidth, imageFile, imageHash, imagePoint, naturalWidth,
  sendPhoto, showOriginal, verifyImage, zoomPhoto } from './mind-map-images';

if (process.env.MIND_MAP_WEBKIT) test('WebKit phone opens and dismisses a picture in a narrow viewport', async () => {
  const browser = await webkit.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 320, height: 700 }, isMobile: true, hasTouch: true });
    await preferences(page, 14, false);
    await startWeb(page);
    const map = await enter(page, 'phone');
    await map.locator('#templates [data-layout=right]').tap();
    await map.locator('.me-main .me-tpc').first().tap();
    await attachImage(page);
    const image = map.locator('.me-tpc > img');
    await expect.poll(() => naturalWidth(image)).toBe(288);
    await screenshot(page, 'webkit-selected');
    await showOriginal(page, image, true);
    await checkOriginal(page, 'webkit');
    await expect(map.locator('footer')).toBeHidden();
  } finally { await browser.close(); }
});

for (const mode of ['local', 'web'] as const) {
  test(mode + ' shows images only on topics and opens the exact original on double-click', async ({ page }) => {
    await preferences(page, 14, false);
    if (mode === 'web') await startWeb(page);
    const map = await enter(page, mode);
    await logicSheet(page);
    await verifyImage(page, mode, mode === 'local');
    const node = map.locator('.me-main .me-tpc').first();
    await node.locator('.text').dblclick({ force: true });
    await expect(map.locator('#input-box')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('.cs-image-viewer')).toHaveCount(0);
    await node.click({ button: 'right' });
    const items = map.locator('#menu button');
    const actions = await items.allTextContents();
    expect(actions).toContain('查看图片');
    expect(actions).toContain('移除图片');
    await screenshot(page, mode + '-image-menu');
    await page.keyboard.press('Escape');
    await pressAndHold(page, node);
    await expect(items).toHaveText(actions);
    await map.locator('#menu [data-action=removeImage]').click();
    await map.locator('#modal .destructive').click();
    await expect(node.locator('img')).toHaveCount(0);
    await map.locator('#undo').click();
    await expect(node.locator('img')).toBeVisible();
    await expect(map.locator('footer')).toBeHidden();
  });
}

test('dragging a picture on the root pans, while double-clicking a floating picture opens the original',
  async ({ page }) => {
    await preferences(page, 14, false);
    const map = await enter(page, 'local');
    await logicSheet(page);
    const root = map.locator('.me-root .me-tpc');
    await attachImage(page);
    await expect.poll(() => naturalWidth(root.locator('img'))).toBe(fullWidth);
    await dragCenter(page, 'local-root-image');
    await expect(page.locator('.cs-image-viewer')).toHaveCount(0);
    await map.locator('#canvas').dblclick({ position: { x: 140, y: 140 } });
    const floating = map.locator('.floating .me-tpc');
    await expect(floating).toBeVisible();
    await page.keyboard.press('Enter');
    await floating.click();
    await attachImage(page);
    await expect.poll(() => naturalWidth(floating.locator('img'))).toBe(fullWidth);
    await screenshot(page, 'local-floating-image');
    await showOriginal(page, floating.locator('img'));
    await checkOriginal(page, 'local-floating');
    await expect(floating).toHaveClass(/selected/);
  });

test('a topic gallery keeps every image accessible alongside a non-image attachment', async ({ page }) => {
  await preferences(page, 20, true);
  const map = await enter(page, 'local');
  await logicSheet(page);
  const root = map.locator('.me-root .me-tpc');
  await attachImage(page);
  await attachImage(page, { name: 'icon.png', mimeType: 'image/png',
    buffer: readFileSync(new URL('../src-tauri/icons/icon.png', import.meta.url)) });
  const [picker] = await Promise.all([page.waitForEvent('filechooser'), map.locator('#attach').click()]);
  await picker.setFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('notes') });
  await expect(map.locator('footer .file')).toHaveCount(1);
  await expect(map.locator('footer')).toContainText('notes.txt');
  await expect(root.locator('.icons')).toContainText('+1');
  await screenshot(page, 'local-mixed');
  await showOriginal(page, root.locator('img'));
  await expect.poll(() => naturalWidth(page.locator('.cs-image-stage img'))).toBe(fullWidth);
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => naturalWidth(page.locator('.cs-image-stage img'))).toBe(512);
  await screenshot(page, 'local-gallery');
  await page.keyboard.press('Escape');
  await expect(page.locator('.cs-image-viewer')).toHaveCount(0);
  await root.click({ button: 'right' });
  await map.locator('#menu [data-action=removeImage]').click();
  await map.locator('#menu').getByText('icon.png').click();
  await map.locator('#modal .destructive').click();
  await expect(root.locator('.icons')).not.toContainText('+1');
  await expect.poll(() => naturalWidth(root.locator('img'))).toBe(fullWidth);
  await expect(map.locator('footer')).toContainText('notes.txt');
});

test('PNG export embeds the original image in a standalone diagram', async ({ page }) => {
  await preferences(page, 14, false);
  const map = await enter(page, 'local');
  await logicSheet(page);
  await map.locator('.me-main .me-tpc').first().click();
  await attachImage(page);
  await expect.poll(() => naturalWidth(map.locator('.me-tpc > img'))).toBe(fullWidth);
  await map.locator('#export').click();
  const [download] = await Promise.all([page.waitForEvent('download'),
    map.locator('[data-action=exportPng]').click()]);
  const path = captures + 'local-image-export.png';
  await download.saveAs(path);
  // The orange tile in the attached photo is absent from the chart's blue and black theme.
  const pixels = await page.evaluate(async src => {
    const image = new Image();
    image.src = src;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.width;
    canvas.height = image.height;
    const context = canvas.getContext('2d')!;
    context.drawImage(image, 0, 0);
    const { data } = context.getImageData(0, 0, image.width, image.height);
    let orange = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i] > 180 && data[i + 1] < 155 && data[i + 2] < 70) orange++;
    }
    return orange;
  }, 'data:image/png;base64,' + readFileSync(path).toString('base64'));
  expect(pixels).toBeGreaterThan(100);
});

async function hasOriginal(page: Page) {
  return page.evaluate(hash => new Promise<boolean>((resolve, reject) => {
    const request = indexedDB.open('remoteai-mind-map-assets');
    request.onsuccess = () => {
      const db = request.result;
      const keys = db.transaction('files').objectStore('files').getAllKeys();
      keys.onerror = () => reject(keys.error);
      keys.onsuccess = () => {
        resolve(keys.result.some(key => Array.isArray(key) && key.length === 2 && key[1] === hash));
        db.close();
      };
    };
  }), imageHash);
}

test('missing originals remain retryable when the device with the file reconnects', async ({ page, browser }) => {
  const broker = new AttachmentBroker();
  await broker.install(page.context());
  await preferences(page, 20, true);
  await page.setViewportSize({ width: 1050, height: 780 });
  const file = { name: imageFile.name, hash: imageHash, mime: 'image/png', size: imageFile.buffer.length };
  const storage = { revision: 1, document: { id: 'root', topic: '资料', files: [file] } };
  await startWeb(page, storage, true);
  const map = await enter(page, 'web');
  await expect.poll(() => broker.recoveryRequests).toBe(1);
  await showOriginal(page, map.locator('.me-tpc > img'));
  const retry = page.locator('.cs-image-original');
  await expect(retry).toHaveText('重新加载原图');
  expect(await hasOriginal(page)).toBe(false);
  await screenshot(page, 'web-missing');
  const sender = await browser.newPage();
  try {
    await broker.install(sender.context());
    await preferences(sender, 14, false);
    await startWeb(sender, cloudStorage(), true);
    const source = await enter(sender, 'web');
    await attachImage(sender);
    await expect.poll(() => naturalWidth(source.locator('.me-tpc > img'))).toBe(288);
    await retry.click();
    await checkOriginal(page, 'web-retry');
    expect(await hasOriginal(page)).toBe(true);
    await expect.poll(() => naturalWidth(map.locator('.me-tpc > img'))).toBe(288);
    await expect(map.locator('footer')).toBeHidden();
    await screenshot(page, 'web-recovered');
  } finally { await sender.close(); }
});

for (const mode of ['local', 'remote'] as const) {
  test('desktop image transfer follows the selected computer mode ' + mode, async ({ page, browser }) => {
    const broker = new AttachmentBroker();
    const sender = await browser.newPage();
    try {
      const storage = await sendPhoto(sender, broker);
      const revision = storage.revision;
      await broker.install(page.context());
      await preferences(page, 14, false);
      await startDesktop(page, storage, () => ({}), true);
      const map = await enter(page, mode);
      const image = map.locator('.me-tpc > img');
      await expect.poll(() => naturalWidth(image), { timeout: 20_000 }).toBe(mode === 'local' ? fullWidth : 288);
      expect(await hasOriginal(page)).toBe(mode === 'local');
      expect(broker.recoveryRequests).toBe(1);
      await screenshot(page, mode + '-peer');
      await showOriginal(page, image);
      await checkOriginal(page, mode + '-peer');
      expect(await hasOriginal(page)).toBe(true);
      expect(broker.recoveryRequests).toBe(mode === 'local' ? 1 : 2);
      expect(storage.revision).toBe(revision);
    } finally { await sender.close(); }
  });
}

test('phone gets only a thumbnail until double tap, then keeps the verified original offline',
  async ({ page, browser }) => {
    const broker = new AttachmentBroker();
    const phone = await browser.newPage({ viewport: { width: 393, height: 810 }, hasTouch: true, isMobile: true });
    try {
      const storage = await sendPhoto(page, broker);
      const revision = storage.revision;
      await broker.install(phone.context());
      await preferences(phone, 18, true);
      await startWeb(phone, storage, true);
      const receiver = await enter(phone, 'phone');
      const image = receiver.locator('.me-tpc > img');
      await expect.poll(() => naturalWidth(image), { timeout: 20_000 }).toBe(288);
      const { x, y } = await imagePoint(image);
      await phone.touchscreen.tap(x, y);
      await expect(receiver.locator('footer')).toBeHidden();
      await expect(phone.locator('.cs-image-viewer')).toHaveCount(0);
      expect(await hasOriginal(phone)).toBe(false);
      expect(broker.recoveryRequests).toBe(1);
      await screenshot(phone, 'phone-selected');
      await phone.waitForTimeout(320);
      await showOriginal(phone, image, true);
      await checkOriginal(phone, 'phone');
      expect(await hasOriginal(phone)).toBe(true);
      expect(broker.recoveryRequests).toBe(2);
      expect(broker.relayFrames).toBeGreaterThan(0);
      expect(storage.revision).toBe(revision);
      await page.close();
      await receiver.locator('#back').tap();
      await enter(phone, 'phone');
      await expect.poll(() => naturalWidth(image)).toBe(288);
      await showOriginal(phone, image, true);
      await zoomPhoto(phone);
      await downloadPhoto(phone);
      await checkOriginal(phone, 'phone-cached');
      expect(broker.recoveryRequests).toBe(2);
    } finally { await phone.close(); }
  });
