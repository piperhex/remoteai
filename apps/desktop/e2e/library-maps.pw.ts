import { expect, test } from '@playwright/test';
import { archiveName, xmindFixture } from './mind-map-archive';
import { MapCatalog } from './mind-map-catalog';
import { cloudStorage, editTitle, enterDiscovery, enterLibrary, mapEntry, newFile, preferences, startDesktop,
  startWeb, waitForFiles } from './mind-map-support';
import { action, capture, folder, node, row, submit } from './library-gestures';

for (const mode of ['local', 'remote', 'web'] as const) {
  test(mode + ' switches maps using the sidebar and protects the last inline edit', async ({ page }) => {
    await preferences(page, 14, false);
    const storage = cloudStorage(new MapCatalog());
    if (mode === 'remote') await startDesktop(page, storage, () => ({}));
    if (mode === 'web') await startWeb(page, storage);
    const map = await enterLibrary(page, mode);
    await folder(page, '项目资料');
    await newFile(page, '首页');
    await editTitle(page, '第一份内容');
    await action(page, '项目资料', '新建导图');
    await submit(page, '发布计划');
    await expect(map.locator('#map-name')).toHaveText('发布计划');
    await map.locator('#edit').click();
    await map.locator('#input-box').fill('正在输入');
    await row(page, '首页').click();
    await expect(map.locator('.me-root .text')).toHaveText('第一份内容');
    await row(page, '发布计划').click();
    await expect(map.locator('.me-root .text')).toHaveText('正在输入');
    await action(page, '发布计划', '创建副本');
    await submit(page, '备份');
    await expect(node(page, '备份')).toHaveAttribute('aria-level', '2');
    await expect(map.locator('#map-name')).toHaveText('备份');
    await expect(map.locator('.me-root .text')).toHaveText('正在输入');
    await capture(page, 'mind-map-' + mode + '-light-14-switch');
    await page.evaluate(() => {
      const write = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (key.startsWith('remoteai.mind-map.') && value.includes('未保存的内容')) {
          throw new DOMException('Storage unavailable', 'QuotaExceededError');
        }
        write.call(this, key, value);
      };
    });
    await map.locator('#edit').click();
    await map.locator('#input-box').fill('未保存的内容');
    await row(page, '首页').click();
    await expect(page.locator('.map-notice')).toContainText('未保存');
    await expect(map.locator('#map-name')).toHaveText('备份');
    await expect(map.locator('.me-root .text')).toHaveText('未保存的内容');
  });
}

test('Web imports a map into a specific folder with the editor open and keeps that path after restart',
  async ({ page }) => {
    await preferences(page, 18, true);
    await startWeb(page, cloudStorage(new MapCatalog()));
    const map = await enterLibrary(page, 'web');
    await folder(page, '资料');
    await newFile(page, '方案');
    const [picker] = await Promise.all([page.waitForEvent('filechooser'), action(page, '资料', '导入文件')]);
    await picker.setFiles(await xmindFixture());
    await expect(map.locator('#map-name')).toHaveText(archiveName);
    await expect(node(page, archiveName)).toHaveAttribute('aria-level', '2');
    await enterLibrary(page, 'web');
    await expect(node(page, archiveName)).toHaveAttribute('aria-level', '2');
  });

test.describe('phone', () => {
  test.use({ viewport: { width: 393, height: 820 }, isMobile: true, hasTouch: true });
  test('can retry a blocked map decoder and reach the file list', async ({ page }) => {
    await preferences(page, 18, true);
    await startWeb(page, cloudStorage(new MapCatalog()));
    let blocked = true;
    await page.route(/\/runtime(?:-[\w-]+)?\.js(?:\?.*)?$/, route =>
      blocked && route.request().frame().parentFrame() ? route.abort() : route.continue());
    await enterDiscovery(page, 'phone');
    await mapEntry(page).click();
    await expect(page.getByRole('alert')).toContainText('无法打开页面', { timeout: 10_000 });
    await capture(page, 'mind-map-phone-dark-18-retry');
    blocked = false;
    await page.getByRole('button', { name: /重\s*试/ }).click();
    await waitForFiles(page);
    await newFile(page, '离线导图');
  });
});
