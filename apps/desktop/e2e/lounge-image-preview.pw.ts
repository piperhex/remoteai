import { expect, test, type Page } from '@playwright/test';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';
import { AttachmentBroker } from './lounge-attachments-support';
import { enter } from './lounge-image-source';
import { hostedImageViewer } from './lounge-image-hosted';
import { previewSource } from './lounge-image-preview-source';

test.use({ launchOptions: testBrowserLaunchOptions({ args: ['--blink-settings=caretBrowsingEnabled=true'] }) });

async function capture(page: Page, name: string) {
  await expect(page.locator('.adm-toast-wrap:visible')).toHaveCount(0);
  const clipped = await page.locator('.lounge-image-transfer:visible, .lounge-image-status:visible')
    .evaluateAll(nodes => nodes.some(el => el.scrollWidth > el.clientWidth + 1 ||
      el.getBoundingClientRect().right > innerWidth || el.getBoundingClientRect().left < 0));
  expect(clipped).toBe(false);
  await page.screenshot({ caret: 'initial', path: '../../.codex-tmp/lounge-recovery/' + name + '.png' });
}

for (const mode of ['local', 'remote', 'web', 'mobile']) for (const dark of [false, true]) {
  const variant = mode + (dark ? '-dark' : '-light');
  test(variant + ' shows the preview first, retries on one link and acknowledges only the original',
    async ({ page, context, browser }) => {
      const broker = new AttachmentBroker();
      broker.binaryImages = true;
      broker.holdRequests = true;
      const receiving = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      await broker.install(context); await broker.install(receiving);
      await enter(page, 'local');
      const source = await previewSource(page);
      try {
        const viewer = await receiving.newPage();
        const target = mode === 'remote' ? await hostedImageViewer(viewer, broker, dark)
          : await enter(viewer, mode, dark, true);
        const message = await source.message(target.imageKey());
        const received = (type: string) => target.receipts.some(f => f.id === message.id && f.type === type);
        target.frame(message);
        const card = viewer.locator('.lounge-image-transfer');
        const thumb = card.locator('.lounge-image-thumbnail');
        const full = viewer.locator('.lounge-received-image img');
        await expect.poll(() => broker.waiting).toBe(1);
        await expect(thumb).toHaveJSProperty('naturalWidth', 180);
        await expect(thumb).toBeInViewport();
        const previewWidth = (await thumb.boundingBox())!.width;
        await expect(full).toHaveCount(0);
        await expect.poll(() => received('image-pending')).toBe(true);
        expect(received('receipt')).toBe(false);
        await capture(viewer, variant + '-thumbnail');
        await card.getByRole('button', { name: '取消' }).click();
        const retry = card.getByRole('button', { name: '重试' });
        await expect(retry).toBeVisible();
        await expect(thumb).toBeVisible();
        await capture(viewer, variant + '-retry');
        await retry.click();
        await expect.poll(() => broker.waiting).toBe(2);
        // Late first pairing and new stream are sent in the same turn.
        broker.resumeHeld();
        await expect(card.locator('progress')).toBeVisible({ timeout: 15_000 });
        await expect(thumb).toBeInViewport();
        expect(received('receipt')).toBe(false);
        expect(broker.imageSessions).toHaveLength(2);
        expect(new Set(broker.imageSessions).size).toBe(1);
        expect(broker.binaryRecords).toBeGreaterThan(0);
        await capture(viewer, variant + '-streaming');
        source.resume();
        await expect(full).toHaveJSProperty('naturalWidth', 720, { timeout: 15_000 });
        expect(Math.abs((await full.boundingBox())!.width - previewWidth)).toBeLessThan(2);
        await expect(thumb).toHaveCount(0);
        await expect.poll(() => received('receipt')).toBe(true);
        expect((await full.getAttribute('src'))!.split(',')[1] === source.original).toBe(true);
        await capture(viewer, variant + '-original');
        await full.click();
        await expect(viewer.locator('.cs-image-stage img:visible')).toHaveCount(1);
      } finally { source.resume(); await receiving.close(); }
    });
}
