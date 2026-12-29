import { expect, test, type Locator, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';
import { AttachmentBroker } from './lounge-attachments-support';
import { galleryMessages, galleryPictures } from './lounge-gallery-support';
import { hostedImageViewer } from './lounge-image-hosted';
import { enter } from './lounge-image-source';
import { openLoungeAction } from './lounge-mobile-actions';
import { setupLounge } from './lounge-support';

test.use({ launchOptions: testBrowserLaunchOptions({ args: ['--blink-settings=caretBrowsingEnabled=true'] }) });

async function expectPhoto(dialog: Locator, images: string[], index: number) {
  const image = dialog.locator('.cs-image-stage img');
  await expect.poll(() => image.evaluate((node, url) =>
    node instanceof HTMLImageElement && node.src === url && node.complete && node.naturalWidth > 0, images[index]))
    .toBe(true);
  await expect(dialog.locator('.cs-image-previous')).toBeEnabled({ enabled: index > 0 });
  await expect(dialog.locator('.cs-image-next')).toBeEnabled({ enabled: index < images.length - 1 });
}

async function checkControls(page: Page, dialog: Locator) {
  const { width, height } = page.viewportSize()!;
  const previous = dialog.getByRole('button', { name: '上一个' });
  const next = dialog.getByRole('button', { name: '下一个' });
  await expect(previous).toHaveAttribute('aria-keyshortcuts', 'ArrowLeft');
  await expect(next).toHaveAttribute('aria-keyshortcuts', 'ArrowRight');
  for (const button of [previous, next]) {
    await expect(button).toBeInViewport();
    await expect(button).toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
    const bounds = (await button.boundingBox())!;
    expect(bounds.y + bounds.height / 2).toBeCloseTo(height / 2, 0);
    const inset = button === previous ? bounds.x : width - bounds.x - bounds.width;
    expect(inset).toBe(width <= 640 ? 12 : 24);
  }
  return { previous, next };
}

async function checkHistory(page: Page, dialog: Locator, images: string[], capture: (name: string) => Promise<Buffer>) {
  await openLoungeAction(page, '历史记录');
  const history = page.getByRole('dialog', { name: /^历史记录(?:\s|$)/ });
  await history.getByRole('textbox').fill('蓝色的湖面');
  const result = history.getByRole('button', { name: '查看图片' });
  await expect(result).toHaveCount(1);
  await result.click(); await expectPhoto(dialog, images, 2);
  await page.keyboard.press('ArrowLeft'); await expectPhoto(dialog, images, 1);
  await capture('history');
  await page.keyboard.press('Escape');
  await expect(history).toBeVisible();
  await expect(history.getByRole('textbox')).toHaveValue('蓝色的湖面');
}

for (const mode of ['local', 'remote', 'web', 'mobile']) for (const dark of [false, true]) {
  const variant = mode + (dark ? '-dark-narrow' : '-light');
  test(`${variant} pages in the same private chat and history by button and keyboard`, async ({ page, context }) => {
    const broker = new AttachmentBroker();
    await broker.install(context);
    const relay = mode === 'remote' ? await hostedImageViewer(page, broker, dark) : await enter(page, mode, dark);
    const capture = (name: string) => page.screenshot({ caret: 'initial', animations: 'disabled',
      path: `../../.codex-tmp/lounge-gallery/screens/${variant}-${name}.png` });
    const images = await galleryPictures(page);
    galleryMessages(images).forEach(message => relay.frame(message));
    const pictures = page.getByRole('log').getByRole('button', { name: '查看图片' });
    await expect(pictures).toHaveCount(3);
    await expect(page.getByText('请先登录', { exact: true }).filter({ visible: true })).toHaveCount(0);
    const composer = page.locator('.lounge-composer textarea');
    await composer.fill('保留草稿');
    await expect(composer).not.toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
    await capture('chat');
    await pictures.nth(1).click();
    const dialog = page.getByRole('dialog', { name: '查看图片' });
    await expectPhoto(dialog, images, 1);
    const { previous, next } = await checkControls(page, dialog);
    await capture('middle');
    await page.keyboard.press('Shift+ArrowLeft');
    await expectPhoto(dialog, images, 1);
    await dialog.getByRole('button', { name: '放大图片' }).click();
    await dialog.getByRole('button', { name: '旋转图片' }).click();
    await page.keyboard.press('ArrowRight');
    await expectPhoto(dialog, images, 2);
    await expect(dialog.locator('.cs-image-stage img')).toHaveAttribute('style', /rotate\(0deg\) scale\(1\)/);
    await page.keyboard.press('ArrowRight');
    await expectPhoto(dialog, images, 2);
    await capture('last');
    await previous.click(); await expectPhoto(dialog, images, 1);
    await page.keyboard.press('ArrowLeft'); await expectPhoto(dialog, images, 0);
    await page.keyboard.press('ArrowLeft'); await expectPhoto(dialog, images, 0);
    await capture('first');
    await next.click(); await expectPhoto(dialog, images, 1);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(composer).toHaveValue('保留草稿');
    await composer.press('End'); await composer.press('ArrowLeft');
    await expect(composer).toHaveJSProperty('selectionStart', 3);
    await checkHistory(page, dialog, images, capture);
  });
}

test('group gallery includes a new picture and excludes private messages while open', async ({ page }) => {
  const relay = await setupLounge(page);
  await page.goto('/e2e/lounge-harness.html?mode=local');
  await relay.ready();
  await page.getByRole('button', { name: '在线交流', exact: true }).click();
  const images = await galleryPictures(page);
  relay.push('first', [images[0]]);
  await page.getByRole('button', { name: '查看图片' }).click();
  const dialog = page.getByRole('dialog', { name: '查看图片' });
  await expectPhoto(dialog, images.slice(0, 1), 0);
  relay.frame(galleryMessages(images)[1]);
  relay.push('second', [images[1], images[2]]);
  await expectPhoto(dialog, images, 0);
  await page.keyboard.press('ArrowRight'); await expectPhoto(dialog, images, 1);
  await page.screenshot({ caret: 'initial', path: '../../.codex-tmp/lounge-gallery/screens/local-group-middle.png' });
  await page.keyboard.press('ArrowRight'); await expectPhoto(dialog, images, 2);
});

test('crosses multiple local history pages beyond the recent chat while offline', async ({ page, context }) => {
  const relay = await setupLounge(page, true);
  await page.goto('http://127.0.0.1:1486/web/');
  await relay.ready();
  await page.getByRole('button', { name: '在线交流', exact: true }).click();
  const images = await galleryPictures(page);
  const [group] = galleryMessages(images);
  const count = 325;
  const newest = Date.now();
  for (let index = 0; index < count; index++) {
    const picture = [0, 10, count - 1].indexOf(index);
    relay.frame({ ...group, id: `photo-history-${index}`, sentAt: new Date(newest - count + index).toISOString(),
      text: `记录 ${index}`, images: picture < 0 ? [] : [images[picture]] });
  }
  const log = page.getByRole('log');
  await expect(log.getByText('记录 324', { exact: true })).toBeVisible({ timeout: 30_000 });
  const visible = log.getByRole('button', { name: '查看图片' });
  await expect(visible).toHaveCount(1);
  await context.setOffline(true);
  await visible.click();
  const dialog = page.getByRole('dialog', { name: '查看图片' });
  await expectPhoto(dialog, images, 2);
  await page.keyboard.press('ArrowLeft'); await expectPhoto(dialog, images, 1);
  await page.keyboard.press('ArrowLeft'); await expectPhoto(dialog, images, 0);
  await page.keyboard.press('ArrowRight'); await expectPhoto(dialog, images, 1);
  await page.keyboard.press('ArrowRight'); await expectPhoto(dialog, images, 2);
});

test('cached attachments page in both directions and download the selected original', async ({ page, context }) => {
  const broker = new AttachmentBroker();
  await broker.install(context);
  const relay = await enter(page, 'local');
  const images = await galleryPictures(page);
  await page.locator('.lounge-composer input[accept]').setInputFiles(images.slice(0, 2).map((url, index) => ({
    name: `photo-${index}.png`, mimeType: 'image/png', buffer: Buffer.from(url.split(',')[1], 'base64'),
  })));
  await page.getByRole('button', { name: '发送', exact: true }).click();
  const attachments = page.locator('.lounge-message.is-own .lounge-received-image');
  await expect(attachments).toHaveCount(2);
  relay.frame(galleryMessages(images).at(-1)!);
  const pictures = page.getByRole('log').getByRole('button', { name: '查看图片' });
  await expect(pictures).toHaveCount(3);
  await pictures.last().click();
  const dialog = page.getByRole('dialog', { name: '查看图片' });
  await expectPhoto(dialog, images, 2);
  await page.keyboard.press('ArrowLeft'); await expectPhoto(dialog, images, 1);
  const downloading = page.waitForEvent('download');
  await dialog.getByRole('button', { name: '下载图片' }).click();
  const path = await (await downloading).path();
  expect(await readFile(path!)).toEqual(Buffer.from(images[1].split(',')[1], 'base64'));
  await dialog.locator('.cs-image-previous').click(); await expectPhoto(dialog, images, 0);
  await page.keyboard.press('ArrowRight'); await expectPhoto(dialog, images, 1);
  await page.keyboard.press('Escape');
  await attachments.first().click(); await expectPhoto(dialog, images, 0);
  await page.keyboard.press('ArrowRight'); await expectPhoto(dialog, images, 1);
  expect(broker.attachmentRequests).toHaveLength(0);
});
