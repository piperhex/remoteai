import { test, expect, type Page } from '@playwright/test';
import { capture, edit, formula, frame, ready, row, select, start, visit } from './workbooks-support';

async function populate(page: Page) {
  await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('remoteai-workbooks');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(['workbooks', 'packages'], 'readwrite');
        const index = tx.objectStore('workbooks');
        const content = tx.objectStore('packages');
        const cursor = index.openCursor();
        cursor.onsuccess = () => {
          const first = cursor.result!;
          const original = first.value;
          const scope = (first.primaryKey as string[])[0];
          const file = content.get(first.primaryKey);
          file.onsuccess = () => {
            for (let i = 1; i <= 28; i++) {
              const id = crypto.randomUUID();
              const info = { ...original, id, sync: undefined, name: '费用明细 ' + i,
                updated: original.updated - i * 3600000 };
              index.add(info, [scope, id]);
              content.add(file.result, [scope, id]);
            }
          };
        };
        tx.oncomplete = () => resolve();
        tx.onabort = tx.onerror = () => reject(tx.error);
      });
    } finally { db.close(); }
  });
}

async function endOfList(page: Page, touch: boolean) {
  const rows = page.locator('.workbook-rows');
  const box = (await rows.boundingBox())!;
  if (!touch) {
    await rows.hover();
    await page.mouse.wheel(0, 3500);
  } else {
    const client = await page.context().newCDPSession(page);
    const point = (ratio: number) => [{ x: box.x + box.width / 2, y: box.y + box.height * ratio }];
    try {
      // The privacy footer wraps at larger font sizes. Budget swipes from the visible list height.
      const passes = await rows.evaluate(node => Math.ceil(2 * node.scrollHeight / node.clientHeight));
      for (let pass = 0; pass < passes; pass++) {
        await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: point(.88) });
        for (const at of [.75, .6, .45, .3, .15]) {
          await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: point(at) });
        }
        await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        if (await rows.evaluate(node => node.scrollTop + node.clientHeight >= node.scrollHeight - 1)) break;
      }
    } finally { await client.detach(); }
  }
  await expect.poll(() => rows.evaluate(node => node.scrollHeight - node.scrollTop - node.clientHeight))
    .toBeLessThanOrEqual(1);
  await expect(row(page).last()).toBeInViewport({ ratio: .99 });
}

for (const mode of ['local', 'remote', 'web', 'phone'] as const) {
  const touch = mode === 'phone';
  test.describe(mode, () => {
    test.use({ hasTouch: touch, isMobile: touch });
    for (const [size, dark] of [[14, false], [19, true]] as const) {
      test('scrolls the workbook list at ' + size + 'px', async ({ page }) => {
        const label = mode + (dark ? '-dark-19' : '-light-14');
        await start(page, mode, { size, dark });
        await visit(page, mode);
        await page.locator('.workbook-add').click();
        await ready(page, '工作簿1');
        await edit(page, 'A1', '用于验证');
        await frame(page).locator('.title button').first().click();
        const rows = page.locator('.workbook-rows');
        await expect(row(page)).toHaveCount(1);
        expect(await rows.evaluate(node => node.scrollHeight <= node.clientHeight)).toBe(true);
        await capture(page, label + '-short');
        await populate(page);
        await visit(page, mode);
        await expect(row(page)).toHaveCount(29);
        const metrics = await rows.evaluate(node => ({
          overflow: node.scrollHeight > node.clientHeight,
          edge: node.parentElement!.getBoundingClientRect().right - node.getBoundingClientRect().right,
          track: getComputedStyle(node, '::-webkit-scrollbar').width,
          thumb: getComputedStyle(node, '::-webkit-scrollbar-thumb').minHeight,
        }));
        expect(metrics).toMatchObject({ overflow: true, track: '8px', thumb: '36px' });
        expect(metrics.edge).toBeLessThanOrEqual(1.1);
        await endOfList(page, touch);
        await capture(page, label + '-overflow');
        await row(page).last().click();
        await ready(page, '费用明细 28');
        await select(page, 'A1');
        await expect(formula(page)).toHaveValue('用于验证');
      });
    }
  });
}
