import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { archiveName, topicName, xmindFixture } from './mind-map-archive';
import { MapCatalog } from './mind-map-catalog';
import { captures, cloudStorage, editor, enterLibrary, preferences, screenshot, startWeb } from './mind-map-support';

// Let Chromium supply actual disk-backed Files across the sandbox boundary.
async function dropFiles(page: Page, paths: string[], capture?: string) {
  const list = await page.locator('.map-decoder').count() > 0;
  const area = list ? page.locator('.mind-map-rows') : page.locator('.map-frame iframe');
  const overlay = list ? page.locator('.notes-drop') : editor(page).locator('#map-drop');
  const rect = await area.boundingBox();
  if (!rect) throw new Error('Missing map frame');
  const session = await page.context().newCDPSession(page);
  const params = { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2,
    data: { files: paths, items: [], dragOperationsMask: 1 } };
  try {
    await session.send('Input.dispatchDragEvent', { ...params, type: 'dragEnter' });
    await session.send('Input.dispatchDragEvent', { ...params, type: 'dragOver' });
    await expect(overlay).toBeVisible();
    if (capture) await screenshot(page, capture);
    await session.send('Input.dispatchDragEvent', { ...params, type: 'drop' });
    await expect(overlay).toBeHidden();
  } finally { await session.detach(); }
}

test('Web opens disk files from Chromium, rejects a batch and accepts its own saved archive', async ({
  page, browserName,
}, info) => {
  test.skip(browserName !== 'chromium', 'This check exercises Chromium file delivery.');
  await preferences(page, 18, true);
  await startWeb(page, cloudStorage(new MapCatalog()));
  const map = await enterLibrary(page, 'web');
  const address = page.url();
  const source = await xmindFixture();
  const input = info.outputPath(source.name);
  await writeFile(input, source.buffer);
  await dropFiles(page, [input], 'web-disk-library');
  await expect(map.locator('#map-name')).toHaveText(archiveName);
  await expect(map.locator('.me-root .text')).toHaveText(topicName);
  await map.locator('#export').click();
  const [download] = await Promise.all([page.waitForEvent('download'),
    map.locator('[data-action=exportRmind]').click()]);
  const saved = info.outputPath(download.suggestedFilename());
  await download.saveAs(saved);
  await dropFiles(page, [input, saved]);
  await expect(map.locator('#hint')).toContainText('请一次选择一个');
  await expect(map.locator('#map-name')).toHaveText(archiveName);
  await dropFiles(page, [saved], 'web-disk-canvas');
  await expect(map.locator('#map-name')).toHaveText(archiveName + ' 2');
  await expect(map.locator('.me-root .text')).toHaveText(topicName);
  await map.locator('#export').click();
  const [xmind] = await Promise.all([page.waitForEvent('download'), map.locator('[data-action=exportXmind]').click()]);
  expect(xmind.suggestedFilename()).toBe('产品路线.xmind');
  const converted = resolve(captures, xmind.suggestedFilename());
  await xmind.saveAs(converted);
  await dropFiles(page, [converted]);
  await expect(map.locator('#map-name')).toHaveText('产品路线');
  await expect(map.locator('#sheets button')).toHaveText(['概览', '产品路线']);
  await expect(map.locator('#sheets [aria-selected=true]')).toHaveText('产品路线');
  await expect(page).toHaveURL(address);
});
