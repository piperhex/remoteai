import { expect, test, webkit, type Page } from '@playwright/test';
import { closeLibraryFile } from './library-navigation';
import { MapCatalog } from './mind-map-catalog';
import { cloudStorage, editor, editTitle, enterLibrary, newFile, preferences, screenshot, startWeb,
  waitForFiles } from './mind-map-support';

const id = '80050000-bab4-4321-9880-012345abcdef';
const name = '独立草稿';

async function editAfterDeletion(page: Page, cloud: MapCatalog, text: string) {
  const map = editor(page);
  const revision = cloud.files.get(id)!.revision;
  cloud.exchange({ fileId: id, revision, device: 'pc', deleted: true });
  await editTitle(page, text);
  await expect(map.locator('.conflict')).toContainText('其他设备已删除');
  await expect(map.locator('#accept')).toHaveText('确认删除');
  await expect(map.locator('.me-root .text')).toHaveText(text);
}

test('a deleted file cannot overwrite local edits until the user chooses which version to keep', async ({ page }) => {
  const cloud = new MapCatalog();
  cloud.seed(id, name, { id: 'root', topic: '初稿' });
  await preferences(page, 14, false);
  await startWeb(page, cloudStorage(cloud));
  const map = await enterLibrary(page, 'web');
  await page.locator('.mind-map-rows').getByRole('button', { name, exact: true }).click();
  await expect(map.locator('#status')).toHaveText('已同步');
  await editAfterDeletion(page, cloud, '保留的内容');
  await screenshot(page, 'web-file-conflict');
  await closeLibraryFile(page);
  await waitForFiles(page);
  await expect(page.locator('.mind-map-row small')).toContainText('其他设备修改');
  await screenshot(page, 'web-conflict-list');
  await page.locator('.mind-map-rows').getByRole('button', { name, exact: true }).click();
  await map.locator('#keep').click();
  await expect.poll(() => cloud.files.get(id)?.document?.topic).toBe('保留的内容');
  await expect(map.locator('#status')).toHaveText('已同步');
  await editAfterDeletion(page, cloud, '决定删除');
  await map.locator('#accept').click();
  await waitForFiles(page);
  await expect(page.locator('.mind-map-rows [data-file]')).toHaveCount(0);
  await enterLibrary(page, 'web');
  await expect(page.locator('.mind-map-rows [data-file]')).toHaveCount(0);
  expect(cloud.list().files).toEqual([]);
});

test('a deliberately long file name wraps without covering the menu or creating a horizontal scrollbar',
  async ({ page }) => {
    const file = '研发计划与测试日志'.repeat(10);
    test.setTimeout(45_000);
    await page.setViewportSize({ width: 320, height: 710 });
    await preferences(page, 18, true);
    await startWeb(page, cloudStorage(new MapCatalog()));
    const map = await enterLibrary(page, 'phone');
    await newFile(page, file);
    await expect(map.locator('#map-name')).toHaveText(file);
    await screenshot(page, 'phone-long-editor');
    await map.locator('#back').click();
    await waitForFiles(page);
    await expect(page.locator('.mind-map-rows').getByRole('button', { name: file, exact: true })).toBeVisible();
    const fits = await page.locator('.mind-map-rows').evaluate(grid => grid.scrollWidth === grid.clientWidth);
    expect(fits).toBe(true);
    const target = page.locator('.map-options');
    await target.focus();
    await screenshot(page, 'phone-long-name');
    await target.press('Enter');
    await page.getByRole('menuitem', { name: '删除导图', exact: true }).click();
    await expect(page.getByRole('dialog').locator('strong')).toHaveText(file);
    await screenshot(page, 'phone-long-confirm');
    await page.keyboard.press('Escape');
    await expect(page.locator('.mind-map-rows [data-file]')).toHaveCount(1);
  });

test('Back protects an edit that fails to save as its input loses focus', async ({ page }) => {
  await preferences(page, 14, false);
  const map = await enterLibrary(page, 'local');
  await page.evaluate(() => {
    const write = Storage.prototype.setItem;
    Storage.prototype.setItem = function(key, value) {
      if (key.startsWith('remoteai.mind-map.') && value.includes('未写入的内容')) {
        throw new DOMException('Mock storage capacity reached', 'QuotaExceededError');
      }
      write.call(this, key, value);
    };
  });
  await newFile(page, '草稿');
  await editTitle(page, '原有内容');
  await map.locator('#edit').click();
  await map.locator('#input-box').fill('未写入的内容');
  // Exercise hardware Back with the inline editor still focused, independently of the toolbar layout.
  await map.locator('#input-box').evaluate(() => {
    if (!('renderMindMap' in window) || typeof window.renderMindMap !== 'function') throw new Error('Missing host');
    window.renderMindMap({ type: 'hardwareBack' });
  });
  await expect(map.locator('#modal')).toContainText('还有修改未保存');
  await screenshot(page, 'local-unsaved');
  await map.locator('#modal [data-action=cancel]').click();
  await map.getByRole('button', { name: '收起文件列表' }).click();
  await expect(page.locator('.mind-map-library')).toBeHidden();
  await expect(map.locator('#modal')).toBeHidden();
  await expect(map.locator('.me-root .text')).toHaveText('未写入的内容');
  await map.getByRole('button', { name: '展开文件列表' }).click();
  await expect(page.locator('.mind-map-library')).toBeVisible();
  await expect(map.locator('.me-root .text')).toHaveText('未写入的内容');
  await closeLibraryFile(page);
  await map.locator('#modal .destructive').click();
  await waitForFiles(page);
  await page.locator('.mind-map-rows').getByRole('button', { name: '草稿', exact: true }).click();
  await expect(map.locator('.me-root .text')).toHaveText('原有内容');
  await expect(map.locator('#status')).toHaveText('已保存到本机');
  await editTitle(page, '恢复后保存');
  await closeLibraryFile(page);
  await waitForFiles(page);
  await enterLibrary(page, 'local');
  await page.locator('.mind-map-rows').getByRole('button', { name: '草稿', exact: true }).click();
  await expect(map.locator('.me-root .text')).toHaveText('恢复后保存');
});

async function verifyPreview(page: Page) {
  const cover = page.locator('.mind-map-rows').getByRole('button', { name, exact: true }).locator('img');
  await expect(cover).toBeVisible();
  // The five dark branches should form distinct rows with an unclipped margin on each side.
  const bounds = await cover.evaluate(async (image: HTMLImageElement) => {
    await image.decode();
    const canvas = document.createElement('canvas');
    const width = canvas.width = image.naturalWidth, height = canvas.height = image.naturalHeight;
    const context = canvas.getContext('2d')!;
    context.drawImage(image, 0, 0);
    const { data } = context.getImageData(0, 0, width, height);
    const rows = Array<number>(height).fill(0);
    let margin = height;
    for (let index = 0; index < data.length; index += 4) {
      if (data[index + 3] < 230 || Math.max(data[index], data[index + 1], data[index + 2]) > 60) continue;
      const x = index / 4 % width, y = Math.floor(index / 4 / width);
      margin = Math.min(margin, x, width - x, y, height - y);
      rows[y]++;
    }
    const bands = rows.filter((count, y) => count > 25 && (rows[y - 1] ?? 0) <= 25).length;
    return { margin, bands };
  });
  expect(bounds.margin).toBeGreaterThan(3);
  expect(bounds.bands).toBe(5);
}

if (process.env.MIND_MAP_WEBKIT) test('mobile WebKit adds a sibling and opens both files after relaunch', async () => {
  const browser = await webkit.launch();
  try {
    const phone = await browser.newPage({ viewport: { width: 393, height: 810 }, isMobile: true, hasTouch: true });
    phone.setDefaultTimeout(15_000);
    phone.setDefaultNavigationTimeout(60_000);
    await preferences(phone, 14, false);
    await startWeb(phone, cloudStorage(new MapCatalog()));
    const map = await enterLibrary(phone, 'phone');
    await newFile(phone, name);
    await map.locator('#templates [data-layout=right]').tap();
    const branches = map.locator('.me-main .me-tpc');
    await branches.first().tap();
    const plus = '[data-action=addSibling].quick-add';
    await expect(branches.first().locator(plus)).toBeVisible();
    await screenshot(phone, 'webkit-file-plus');
    await branches.first().locator(plus).tap();
    await map.locator('#input-box').fill('手机新增的同级');
    await phone.keyboard.press('Enter');
    await expect(branches.nth(1).locator(plus)).toBeVisible();
    await expect(branches.nth(1).locator('.text')).toHaveText('手机新增的同级');
    await map.locator('#back').tap();
    await waitForFiles(phone);
    await verifyPreview(phone);
    await newFile(phone, '进度');
    await editTitle(phone, '进度表');
    await enterLibrary(phone, 'phone');
    await expect(phone.locator('.mind-map-rows [data-file]')).toHaveCount(2);
    await verifyPreview(phone);
    await screenshot(phone, 'webkit-files');
    await phone.locator('.mind-map-rows').getByRole('button', { name, exact: true }).tap();
    await expect(branches).toHaveCount(5);
    await expect(branches.nth(1).locator('.text')).toHaveText('手机新增的同级');
    await map.locator('#back').tap();
    await waitForFiles(phone);
    await phone.locator('.mind-map-rows').getByRole('button', { name: '进度', exact: true }).tap();
    await expect(map.locator('.me-root .text')).toHaveText('进度表');
  } finally { await browser.close(); }
});
