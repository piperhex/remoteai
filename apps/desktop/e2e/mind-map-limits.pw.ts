import { expect, test } from '@playwright/test';
import { closeLibraryFile } from './library-navigation';
import { cloudStorage, enter, limitCaptures as output, logicSheet, openFirstMap,
  preferences, startDesktop, startWeb } from './mind-map-support';

const small = { mindMapRequestMaxKiB: 1024, mindMapNodeLimit: 1, mindMapAttachmentLimit: 512,
  mindMapAttachmentMaxMiB: 2 };

test('new files respect the configured size and distinct attachment count', async ({ page }) => {
  const storage = cloudStorage();
  await preferences(page, 14, false);
  await startWeb(page, storage);
  await page.route('https://map.test/sync/mind-map/limits', route => route.fulfill({
    json: { ...small, mindMapAttachmentLimit: 1, mindMapNodeLimit: 6000 },
  }));
  const map = await enter(page, 'web');
  const status = map.locator('#status');
  await expect(status).toHaveText('已同步');
  async function attach(name: string, size: number) {
    const [picker] = await Promise.all([page.waitForEvent('filechooser'), map.locator('#attach').click()]);
    await picker.setFiles({ name, mimeType: 'application/octet-stream', buffer: Buffer.alloc(size) });
  }
  await attach('large.bin', 2 * 1024 * 1024 + 1);
  await expect(status).toContainText('2 MiB');
  await page.screenshot({ path: output + 'web-size.png', animations: 'disabled' });
  expect(storage.document).toBeNull();
  await attach('first.bin', 10);
  await expect.poll(() => storage.revision).toBe(1);
  await expect(status).toHaveText('已同步');
  await attach('same.bin', 10);
  await expect.poll(() => storage.revision).toBe(2);
  await expect(status).toHaveText('已同步');
  await attach('second.bin', 11);
  await expect(status).toContainText('1 个不同的附件');
  await page.screenshot({ path: output + 'web-count.png', animations: 'disabled' });
  expect(storage.revision).toBe(2);
});

for (const mode of ['local', 'web', 'phone'] as const) {
  for (const dark of [false, true]) {
    const label = mode + (dark ? '-dark' : '-light');
    test(label + ' refreshes limits once on entry and uploads a previously oversized workbook on reopen',
      async ({ page }) => {
        const storage = cloudStorage();
        const mobile = mode === 'phone';
        await page.setViewportSize(mobile ? { width: 393, height: 810 }
          : { width: dark ? 980 : 1360, height: dark ? 780 : 900 });
        await preferences(page, dark ? 18 : 14, dark);
        let reads = 0;
        const limits = () => ++reads === 1 ? small : { ...small, mindMapNodeLimit: 6000 };
        if (mode === 'local') await startDesktop(page, storage, limits);
        else {
          await startWeb(page, storage);
          await page.route('https://map.test/sync/mind-map/limits', route => {
            expect(route.request().method()).toBe('GET');
            return route.fulfill({ json: limits() });
          });
        }
        const map = await enter(page, mode);
        await expect(map.locator('#status')).toHaveText('已同步');
        await logicSheet(page);
        await expect(map.locator('#status')).toContainText('暂时无法同步');
        expect(storage.document).toBeNull();
        expect(reads).toBe(1);
        const shot = (state: string) => page.screenshot({ path: output + label + '-' + state + '.png',
          animations: 'disabled' });
        await shot('limited');
        await closeLibraryFile(page);
        await openFirstMap(page);
        await expect(map.locator('#status')).toHaveText('已同步');
        await expect(map.locator('#sheets button')).toHaveCount(2);
        expect(storage.document?.id).toBe('remoteai_workbook_v2');
        expect(reads).toBe(2);
        await shot('resumed');
        const key = await page.evaluate(() => Object.keys(localStorage).find(name =>
          name.startsWith('remoteai.mind-map.v1:') && name.endsWith(':limits')));
        expect(key).toBeTruthy();
        const cached = await page.evaluate(name => JSON.parse(localStorage.getItem(name!)!), key);
        expect(cached).toMatchObject({ ...small, mindMapNodeLimit: 6000 });
      });
  }
}
