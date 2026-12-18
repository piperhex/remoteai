import { readFile, writeFile } from 'node:fs/promises';
import { expect, test, webkit, type Page } from '@playwright/test';
import { closeLibraryFile } from './library-navigation';
import { MapCatalog } from './mind-map-catalog';
import { archive, archiveName, browserDrop, desktopDrop, installDesktopDrop, pickMap, topicName,
  xmindFixture, type Archive } from './mind-map-archive';
import { attachImage, imageFile } from './mind-map-images';
import { captures, cloudStorage, editor, editTitle, enterDiscovery, enterLibrary, mapEntry, newFile,
  preferences, screenshot, startDesktop, startWeb, waitForFiles } from './mind-map-support';

type Mode = 'local' | 'remote' | 'web' | 'phone';
async function setup(page: Page, mode: Mode, dark: boolean) {
  await preferences(page, dark ? 18 : 14, dark);
  const storage = cloudStorage(new MapCatalog());
  if (mode === 'remote') await startDesktop(page, storage, () => ({}));
  if (mode === 'web' || mode === 'phone') await startWeb(page, storage);
  return enterLibrary(page, mode);
}

async function exportMap(page: Page, label: string) {
  const map = editor(page);
  if (await map.locator('#export').isVisible()) await map.locator('#export').click();
  else {
    await map.locator('[data-action=newSheet]').click();
    await expect(map.locator('#menu [data-action=importMap]')).toBeVisible();
    await screenshot(page, label + '-file-menu');
    await map.locator('#menu [data-action=export]').click();
  }
  const action = map.locator('[data-action=exportRmind]');
  await expect(action).toBeInViewport();
  await expect(map.locator('#modal textarea')).not.toBeFocused();
  await screenshot(page, label + '-export');
  const [download] = await Promise.all([page.waitForEvent('download'), action.click()]);
  expect(download.suggestedFilename()).toBe(archiveName + '.rmind');
  const buffer = await readFile(await download.path());
  expect(buffer.subarray(0, 5).toString()).toBe('RMIND');
  expect(buffer.includes(imageFile.buffer)).toBe(true);
  expect(buffer.includes(Buffer.from('对比三种方案'))).toBe(true);
  await download.saveAs(captures + label + '.rmind');
  return archive(archiveName + '.RMIND', buffer);
}

async function verifyMap(page: Page, name: string) {
  const map = editor(page);
  await expect(map.locator('#map-name')).toHaveText(name);
  await expect(map.locator('.me-root .text')).toHaveText(topicName);
  await expect(map.locator('#sheets button')).toHaveText(['概览', '产品路线']);
  await expect(map.locator('#sheets [aria-selected=true]')).toHaveText('产品路线');
  await expect(map.locator('.me-main .text')).toHaveText(['用户调研', '方案评审', '正式上线']);
  await expect(map.locator('#undo')).toBeDisabled();
}

async function append(page: Page, file: Archive, label: string) {
  const map = editor(page);
  await map.locator('[data-action=newSheet]').click();
  await pickMap(page, file, '#menu [data-action=importXmind]');
  await expect(map.locator('#modal li')).toHaveText(['概览', '产品路线']);
  await screenshot(page, label + '-append');
  await map.locator('#modal .primary').click();
  await expect(map.locator('#sheets button')).toHaveText(['概览', '产品路线', '概览 2', '产品路线 2']);
  await expect(map.locator('#sheets [aria-selected=true]')).toHaveText('产品路线 2');
  await expect(map.locator('.me-tpc img').first()).toBeVisible();
  await map.locator('#undo').click();
  await expect(map.locator('#sheets button')).toHaveCount(2);
}

async function exercise(page: Page, mode: Mode, dark: boolean, prefix = '') {
  const label = prefix + [mode, dark ? 'dark' : 'light'].join('-');
  const map = await setup(page, mode, dark);
  await expect(page.locator('.mind-map-heading button').nth(2)).toBeInViewport();
  await screenshot(page, label + '-library');
  const source = await xmindFixture();
  await pickMap(page, source);
  await verifyMap(page, archiveName);
  await expect(map.locator('#templates')).toBeHidden();
  await map.locator('.me-main .me-tpc').first().click();
  await attachImage(page);
  const file = await exportMap(page, label);
  await closeLibraryFile(page);
  await waitForFiles(page);
  await pickMap(page, file);
  await verifyMap(page, archiveName + ' 2');
  await expect(map.locator('.me-tpc img')).toBeVisible();
  await screenshot(page, label + '-opened');
  await append(page, file, label);
  await closeLibraryFile(page);
  await waitForFiles(page);
  await expect(page.locator('.mind-map-rows [data-file]')).toHaveCount(2);
  await page.locator('.map-options').first().click();
  await expect(page.getByRole('menuitem', { name: '导出为 .rmind', exact: true })).toBeVisible();
  await screenshot(page, label + '-options');
  const [download] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('menuitem', { name: '导出为 .rmind', exact: true }).click()]);
  expect(download.suggestedFilename()).toBe(archiveName + ' 2.rmind');
  expect((await readFile(await download.path())).includes(imageFile.buffer)).toBe(true);
}

for (const mode of ['local', 'remote', 'web', 'phone'] as const) {
  for (const dark of [false, true]) {
    test.describe(mode + (dark ? '-dark' : '-light'), () => {
      const phone = mode === 'phone';
      const viewport = phone ? { width: 393, height: 810 }
        : dark ? { width: 1000, height: 780 } : { width: 1440, height: 940 };
      test.use({ viewport, hasTouch: true, isMobile: phone });
      test('opens Xmind, saves .rmind with originals and appends a copy as one undo step', async ({ page }) => {
        const errors: string[] = [];
        page.on('pageerror', error => errors.push(error.message));
        await exercise(page, mode, dark);
        expect(errors).toEqual([]);
      });
    });
  }
}

for (const mode of ['local', 'remote', 'web'] as const) {
  test(mode + ' drops both file types on the library and canvas without replacing the open map', async ({ page }) => {
    await preferences(page, 14, false);
    const storage = cloudStorage(new MapCatalog());
    if (mode === 'web') await startWeb(page, storage);
    else await startDesktop(page, storage, () => ({}));
    await enterDiscovery(page, mode);
    if (mode !== 'web') await installDesktopDrop(page);
    await mapEntry(page).click();
    await waitForFiles(page);
    const map = editor(page);
    const drop = (file: Archive, target: string, label: string) => mode === 'web'
      ? browserDrop(page, file, target, label) : desktopDrop(page, file, label);
    const source = await xmindFixture();
    await drop(source, '#files', mode + '-drag-library');
    await verifyMap(page, archiveName);
    await attachImage(page);
    const file = await exportMap(page, mode + '-drag');
    await map.locator('#edit').click();
    await map.locator('#input-box').fill('已保存的修改');
    // Drop before pressing Enter. The inline edit must reach storage before switching the map.
    await drop(file, '#canvas', mode + '-drag-canvas');
    await verifyMap(page, archiveName + ' 2');
    await expect(map.locator('.me-tpc img')).toBeVisible();
    await drop(source, '#canvas', mode + '-drag-xmind');
    await verifyMap(page, archiveName + ' 3');
    await closeLibraryFile(page);
    await waitForFiles(page);
    await drop(file, '#files', mode + '-drag-rmind');
    await verifyMap(page, archiveName + ' 4');
    await closeLibraryFile(page);
    await waitForFiles(page);
    await expect(page.locator('.mind-map-rows [data-file]')).toHaveCount(4);
    await page.locator('.mind-map-rows').getByRole('button', { name: archiveName, exact: true }).click();
    await expect(map.locator('.me-root .text')).toHaveText('已保存的修改');
  });
}

const originals = [
  { name: '会议记录.txt', mimeType: 'text/plain', buffer: Buffer.from('记录讨论要点与下一步安排。') },
  // A short, silent mono PCM recording.
  { name: '语音.wav', mimeType: 'audio/wav',
    buffer: Buffer.from('524946462600000057415645666d74201000000001000100401f0000803e00000200100064617461020000000000',
      'hex') },
];

async function verifyOriginals(page: Page) {
  const map = editor(page);
  await map.locator('.me-main .me-tpc').first().tap();
  for (const file of originals) {
    const open = map.locator('footer [data-action=attach]').filter({ hasText: file.name });
    await expect(open).toBeEnabled();
    const [download] = await Promise.all([page.waitForEvent('download'), open.click()]);
    expect(download.suggestedFilename()).toBe(file.name);
    expect(await readFile(await download.path())).toEqual(file.buffer);
  }
}

test('an offline phone can open the desktop archive with a fresh profile and no attachment cache',
  async ({ page, browser }) => {
    const desktop = await setup(page, 'local', false);
    await pickMap(page, await xmindFixture());
    await verifyMap(page, archiveName);
    await desktop.locator('.me-main .me-tpc').first().click();
    await attachImage(page);
    for (const original of originals) {
      const [picker] = await Promise.all([page.waitForEvent('filechooser'), desktop.locator('#attach').click()]);
      await picker.setFiles(original);
      await expect(desktop.locator('footer')).toContainText(original.name);
    }
    const file = await exportMap(page, 'local-portable');
    const phone = await browser.newPage({ viewport: { width: 360, height: 760 }, isMobile: true, hasTouch: true });
    try {
      await preferences(phone, 14, false);
      const storage = cloudStorage(new MapCatalog());
      await startWeb(phone, storage);
      const map = await enterLibrary(phone, 'phone');
      await expect(phone.locator('.mind-map-rows [data-file]')).toHaveCount(0);
      storage.offline = true;
      await browserDrop(phone, file, '#files', 'phone-drag-library');
      await verifyMap(phone, archiveName);
      await expect(map.locator('.me-tpc img')).toBeVisible();
      await screenshot(phone, 'phone-offline-opened');
      await verifyOriginals(phone);
      await screenshot(phone, 'phone-offline-originals');
      await map.locator('[data-action=newSheet]').click();
      await pickMap(phone, await xmindFixture(true), '#menu [data-action=importMap]');
      await expect(map.locator('.me-root .text')).toHaveText('版本发布');
      await map.locator('#back').click();
      await waitForFiles(phone);
      await expect(phone.locator('.mind-map-rows [data-file]')).toHaveCount(2);
    } finally { await phone.close(); }
  });

test('opens legacy XML Xmind and rejects damaged and unsupported files without leaving the current editor',
  async ({ page }) => {
    const map = await setup(page, 'local', false);
    await newFile(page, '原图');
    await editTitle(page, '继续编辑');
    await pickMap(page, archive('broken.rmind', Buffer.from('bad')), '#importMap');
    await expect(map.locator('#hint')).toContainText('无法导入');
    await expect(map.locator('.me-root .text')).toHaveText('继续编辑');
    await screenshot(page, 'local-damaged');
    await browserDrop(page, archive('invalid.zip', Buffer.from('!')), '#canvas');
    await expect(map.locator('#hint')).toContainText('请一次选择一个');
    await browserDrop(page, archive('broken.XMIND', Buffer.from('!')), '#canvas');
    await expect(map.locator('#hint')).toContainText('无法导入');
    await expect(map.locator('.me-root .text')).toHaveText('继续编辑');
    const legacy = await xmindFixture(true);
    await pickMap(page, legacy, '#importMap');
    await expect(map.locator('.me-root .text')).toHaveText('版本发布');
    await expect(map.locator('.me-main .text')).toHaveText(['需求评审', '上线验收']);
    await expect(map.locator('.me-main .icons').first()).toContainText('✎');
    await screenshot(page, 'local-legacy-xmind');
    await writeFile(captures + 'legacy.xmind', legacy.buffer);
    await closeLibraryFile(page);
    await waitForFiles(page);
    await expect(page.locator('.mind-map-rows [data-file]')).toHaveCount(2);
  });

test.describe('narrow phone', () => {
  test.use({ viewport: { width: 320, height: 720 }, isMobile: true, hasTouch: true });
  test('updates the file picker and drop instructions offline and falls back to the device language',
    async ({ page }) => {
      await setup(page, 'phone', true);
      await page.context().setOffline(true);
      for (const [language, label] of [
        ['en', 'Import file'], ['ja', 'ファイルを読み込む'], ['ru', 'Импорт файла'], ['unavailable', '导入文件'],
      ]) {
        await page.evaluate(value => {
          const key = 'codex-switch.web.language.v1';
          localStorage.setItem(key, value);
          window.dispatchEvent(new StorageEvent('storage', { key, newValue: value }));
        }, language);
        const button = page.locator('.mind-map-heading button').nth(2);
        await expect(button).toBeInViewport({ ratio: 1 });
        await expect(button).toHaveAccessibleName(label);
        await expect(button).toHaveAttribute('title', /\.rmind.*\.xmind/);
        await expect(page.locator('.mind-map-heading button').nth(1)).toBeInViewport({ ratio: 1 });
        const heading = page.locator('.mind-map-heading');
        expect(await heading.evaluate(header => header.scrollWidth <= header.clientWidth)).toBe(true);
        await screenshot(page, 'phone-language-' + language);
      }
    });
});

if (process.env.MIND_MAP_WEBKIT) test('WebKit phone opens both formats and exports a portable map', async () => {
  test.slow();
  const browser = await webkit.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 393, height: 810 }, isMobile: true, hasTouch: true });
    await exercise(page, 'phone', true, 'webkit-');
  } finally { await browser.close(); }
});
