import { expect, test } from '@playwright/test';
import { closeLibraryFile } from './library-navigation';
import { editor, editTitle, mapEntry, newFile, preferences, waitForFiles } from './mind-map-support';

test('a blocked library or editor can retry without losing an offline map', async ({ page }, info) => {
  await preferences(page, 18, true);
  let blocked = true;
  await page.route(/\/runtime(?:-[\w-]+)?\.js(?:\?.*)?$/, route => {
    if (blocked && route.request().frame().parentFrame()) return route.abort();
    return route.continue();
  });
  const open = async () => {
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await page.locator('.app-sidebar').getByRole('button', { name: '发现', exact: true }).click();
    await mapEntry(page).click();
  };
  const retry = async (stage: string) => {
    await page.locator('iframe[title="思维导图"]').waitFor({ state: 'attached' });
    await page.evaluate(() => window.postMessage({ type: 'ready' }, '*'));
    await expect(page.getByRole('alert')).toContainText('无法打开页面', { timeout: 8_000 });
    await page.screenshot({ path: info.outputPath(stage + '-failed.png') });
    blocked = false;
    await page.getByRole('button', { name: /重\s*试/ }).click();
    await expect(page.locator('iframe[title="思维导图"]')).toHaveAttribute('sandbox', 'allow-scripts');
  };

  await open();
  await expect(page.getByRole('alert')).toContainText('无法打开页面', { timeout: 8_000 });
  await page.getByRole('button', { name: /^返\s*回$/ }).click();
  await expect(page.locator('iframe[title="思维导图"]')).toHaveCount(0);
  await mapEntry(page).click();
  await retry('library');
  await waitForFiles(page);
  const map = editor(page);
  await expect(page.locator('.mind-map-rows [data-file]')).toHaveCount(0);
  await newFile(page, '离线导图');
  await page.context().setOffline(true);
  await editTitle(page, '离线保存的主题');
  await expect(map.locator('#status')).toContainText('已保存到本机');
  await page.context().setOffline(false);
  await open();
  await waitForFiles(page);
  blocked = true;
  await page.locator('.mind-map-row').click();
  await retry('editor');
  await expect(map.locator('.me-root .text')).toHaveText('离线保存的主题');
  await expect(map.getByRole('button', { name: '收起文件列表' })).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', {
    data: { type: 'toggleFileSidebar' }, source: window, origin: 'null',
  })));
  await expect(page.locator('.mind-map-library')).toBeVisible();
  await closeLibraryFile(page);
  await waitForFiles(page);
  await expect(page.locator('.mind-map-rows [data-file]')).toHaveCount(1);
});
