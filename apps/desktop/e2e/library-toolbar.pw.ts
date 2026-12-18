import { expect, test } from '@playwright/test';
import { MapCatalog } from './mind-map-catalog';
import { cloudStorage, enterLibrary, logicSheet, newFile, preferences, startDesktop, startWeb }
  from './mind-map-support';
import { capture, folder } from './library-gestures';

for (const mode of ['local', 'remote', 'web', 'phone'] as const) {
  test(mode + ' keeps toolbar controls reachable beside the file list', async ({ page }) => {
    const phone = mode === 'phone';
    const width = phone ? 393 : 1440;
    await page.setViewportSize({ width, height: phone ? 820 : 940 });
    await preferences(page, 14, false);
    const storage = cloudStorage(new MapCatalog());
    if (mode === 'remote') await startDesktop(page, storage, () => ({}));
    if (mode === 'web' || phone) await startWeb(page, storage);
    const map = await enterLibrary(page, mode);
    await folder(page, '发布计划');
    await newFile(page, '产品设计');
    await logicSheet(page);
    await map.locator('.rhs .me-tpc').first().click();
    await expect(map.locator('header')).toBeVisible();
    const fits = () => map.locator('header, #bottom').evaluateAll(rows =>
      rows.length === 2 && rows.every(row => row.scrollWidth <= row.clientWidth + 1));
    await expect.poll(fits).toBe(true);
    if (!phone) {
      await expect(map.locator('#task')).toBeVisible();
      await expect(map.locator('#gantt')).toBeVisible();
    }
    await capture(page, 'mind-map-' + mode + '-light-14-tools');
    if (!phone) {
      await page.setViewportSize({ width: 990, height: 760 });
      await expect.poll(fits).toBe(true);
      await capture(page, 'mind-map-' + mode + '-light-14-narrow');
    }
  });
}
