import { readFile } from 'node:fs/promises';
import { expect, test, webkit, type Locator, type Page } from '@playwright/test';
import { closeLibraryFile } from './library-navigation';
import { MapCatalog } from './mind-map-catalog';
import { archiveName, pickMap, topicName, xmindFixture } from './mind-map-archive';
import { cloudStorage, editor, editTitle, enterLibrary, preferences, screenshot, startDesktop, startWeb,
  swipeToEnd, waitForFiles } from './mind-map-support';

type Mode = 'local' | 'remote' | 'web' | 'phone';
const button = (name: string) => ({ name, exact: true });

async function save(page: Page, action: string) {
  const map = editor(page);
  if (await map.locator('#export').isVisible()) await map.locator('#export').click();
  else {
    await map.locator('[data-action=newSheet]').click();
    await map.locator('#menu [data-action=export]').click();
  }
  const [file] = await Promise.all([page.waitForEvent('download', { timeout: 15000 }),
    map.locator('#modal [data-action=' + action + ']').click()
      .then(() => expect(map.locator('#hint')).toContainText('已加入下载管理'))]);
  return { name: file.suggestedFilename(), bytes: await readFile(await file.path()) };
}

async function downloads(page: Page, mode: Mode) {
  const map = editor(page);
  if (mode === 'phone') {
    await map.locator('#back').click();
    await waitForFiles(page);
    await page.locator('.mind-map-heading button').first().click();
    await page.locator('.discovery-downloads').click();
  } else {
    await page.locator(mode === 'web' ? '.desktop-sidebar' : '.app-sidebar')
      .getByRole('button', button('下载管理')).click();
  }
  await expect(page.getByRole('heading', button('下载管理'))).toBeVisible();
}

async function exportAll(page: Page, mode: Mode, dark: boolean, label: string) {
  const desktop = mode === 'local' || mode === 'remote';
  await preferences(page, dark ? 18 : 14, dark);
  const storage = cloudStorage(new MapCatalog());
  storage.signedOut = mode === 'local';
  const host = desktop ? await startDesktop(page, storage, () => ({})) : undefined;
  if (!desktop) {
    await startWeb(page, storage);
    await page.addInitScript(() => { Reflect.deleteProperty(window, 'showSaveFilePicker'); });
  }
  const map = await enterLibrary(page, mode);
  await pickMap(page, await xmindFixture());
  await expect(map.locator('#map-name')).toHaveText(archiveName);
  const rmind = await save(page, 'exportRmind');
  await screenshot(page, label + '-hint');
  const xmind = await save(page, 'exportXmind');
  const md = await save(page, 'exportMd');
  const png = await save(page, 'exportPng');
  expect(rmind.name).toBe(archiveName + '.rmind');
  expect(xmind.name).toBe('产品路线.xmind');
  expect(md.bytes.toString()).toContain(topicName);
  expect(png.bytes.subarray(1, 4).toString()).toBe('PNG');
  if (host) {
    expect(host.size).toBe(4);
    for (const { name, bytes } of [rmind, xmind, md, png]) {
      const file = [...host.values()].find(item => item.task.name === name)!;
      expect(file.task.source.owner).toBe(mode === 'local' ? 'desktop-local'
        : JSON.stringify(['desktop', 'https://map.test', 'fixture']));
      expect(file.bytes.equals(bytes)).toBe(true);
    }
  }
  await editTitle(page, '导出后继续编辑');
  if (mode !== 'local') await expect(map.locator('#status')).toHaveText('已同步');
  await downloads(page, mode);
  const { row, rows } = downloadRows(page, mode);
  await expect(rows).toHaveCount(4);
  for (const file of [rmind, xmind, md, png]) {
    await expect(row(file.name)).toContainText('思维导图');
    await expect(row(file.name)).toContainText('已完成');
  }
  await checkListLayout(page, mode, dark, label);
  return { rmind, xmind, host };
}

async function checkListLayout(page: Page, mode: Mode, dark: boolean, label: string) {
  const last = downloadRows(page, mode).row(archiveName + '.rmind');
  if (mode === 'phone' || dark) {
    await screenshot(page, label + '-top');
    if (mode === 'phone') {
      const list = page.locator('.download-manager-list');
      const top = page.locator('.download-manager-navigation');
      const before = await top.boundingBox();
      const gap = await list.evaluate(element => innerWidth - element.getBoundingClientRect().right);
      expect(Math.abs(gap)).toBeLessThan(1);
      if (page.context().browser()?.browserType().name() === 'chromium') await swipeToEnd(page, list);
      else await last.scrollIntoViewIfNeeded();
      await expect(last).toBeInViewport({ ratio: 1 });
      expect(await top.boundingBox()).toEqual(before);
    } else await last.scrollIntoViewIfNeeded();
  }
  await screenshot(page, label);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  if (mode === 'phone' && dark) {
    const viewport = page.viewportSize()!;
    await page.setViewportSize({ width: 320, height: 720 });
    await last.scrollIntoViewIfNeeded();
    const list = page.locator('.download-manager-list');
    expect(await list.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    await expect(last).toBeInViewport({ ratio: 1 });
    await screenshot(page, label + '-narrow');
    await page.setViewportSize(viewport);
  }
}

function downloadRows(page: Page, mode: Mode) {
  const row = (name: string) => page.getByRole('article', button(name));
  const rows = page.locator(mode === 'phone' ? 'article.download-card' : '.dw-ready-row');
  return { row, rows };
}

type Exports = Awaited<ReturnType<typeof exportAll>>;

async function phoneOpenMenu(page: Page, trigger: Locator) {
  await trigger.click();
  await expect(trigger).toHaveAttribute('aria-expanded', 'true');
  const open = page.getByRole('menuitem', button('思维导图'));
  await expect(open).toBeVisible();
  const popup = page.locator('.ant-dropdown').filter({ has: open });
  await expect(popup).not.toHaveClass(/-(enter|appear)/);
  await expect(popup).toHaveCSS('opacity', '1');
  for (const option of await popup.getByRole('menuitem').all()) await expect(option).toBeInViewport({ ratio: 1 });
  return open;
}

async function reopen(page: Page, mode: Mode, label: string, { rmind, xmind }: Exports) {
  const phone = mode === 'phone';
  const map = editor(page);
  const { row, rows } = downloadRows(page, mode);
  // Open a new host session to ensure the editor cannot use an in-memory copy of its last export.
  await enterLibrary(page, mode === 'remote' ? 'local' : mode);
  if (phone) {
    await page.locator('.mind-map-heading button').first().click();
    await page.locator('.discovery-downloads').click();
  } else await downloads(page, mode);
  await expect(rows).toHaveCount(4);
  for (const file of [rmind, xmind]) {
    const trigger = row(file.name).getByRole('button', button('打开'));
    if (phone) {
      const open = await phoneOpenMenu(page, trigger);
      if (file === rmind) await screenshot(page, label + '-menu');
      await open.click();
    } else await trigger.click();
    await expect(map.locator('#map-name')).toHaveText(file === rmind ? archiveName + ' 2' : '产品路线');
    await expect(map.locator('#sheets button')).toHaveText(['概览', '产品路线']);
    await expect(map.locator('.me-root .text')).toHaveText(topicName);
    if (file === rmind) await screenshot(page, label + '-opened');
    await downloads(page, mode);
  }
  if (mode === 'web' || phone) {
    const [again] = await Promise.all([page.waitForEvent('download'),
      row(rmind.name).getByRole('button', button('保存到设备')).click()]);
    expect(again.suggestedFilename()).toBe(rmind.name);
    expect((await readFile(await again.path())).equals(rmind.bytes)).toBe(true);
    await expect(rows).toHaveCount(4);
  }
}

async function removeExport(page: Page, mode: Mode, { rmind, xmind, host }: Exports, label: string) {
  const { row, rows } = downloadRows(page, mode);
  const phone = mode === 'phone';
  if (!phone) {
    await page.getByRole('searchbox').fill('.rmind');
    await expect(rows).toHaveCount(1);
    await row(rmind.name).locator('.dw-icon-button').click();
    await page.getByRole('menuitem', button('删除')).click();
  } else await row(rmind.name).getByRole('button', button('删除')).click();
  const dialog = page.locator('.adm-dialog, .ant-modal-confirm');
  await dialog.getByRole('button', { name: /删\s*除/ }).click();
  await expect(row(rmind.name)).toHaveCount(0);
  if (!phone) await page.getByRole('searchbox').fill('');
  await expect(rows).toHaveCount(3);
  if (host) expect(host.size).toBe(3);
  if (phone) {
    await page.getByRole('button', button('全选')).click();
    await row(xmind.name).getByRole('checkbox').uncheck();
    await page.getByRole('button', button('批量删除（2）')).click();
    await dialog.getByRole('button', { name: /删\s*除/ }).click();
    await expect(rows).toHaveCount(1);
    await expect(dialog).toHaveCount(0);
    await expect(row(xmind.name)).toBeInViewport({ ratio: 1 });
    const list = page.locator('.download-manager-list');
    await expect.poll(() => list.evaluate(node => node.scrollHeight - node.clientHeight)).toBe(0);
    await screenshot(page, label + '-single');
    await phoneOpenMenu(page, row(xmind.name).getByRole('button', button('打开')));
    await screenshot(page, label + '-single-menu');
  }
}

async function exercise(page: Page, mode: Mode, dark: boolean, prefix = '') {
  const label = prefix + [mode, dark ? 'dark' : 'light'].join('-') + '-downloads';
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const saved = await exportAll(page, mode, dark, label);
  await reopen(page, mode, label, saved);
  await removeExport(page, mode, saved, label);
  expect(errors).toEqual([]);
}

for (const mode of ['local', 'remote', 'web', 'phone'] as const) {
  for (const dark of [false, true]) {
    test.describe(mode + (dark ? '-dark' : '-light'), () => {
      const phone = mode === 'phone';
      const viewport = phone ? { width: 393, height: 810 }
        : dark ? { width: 1000, height: 820 } : { width: 1440, height: 940 };
      test.use({ viewport, hasTouch: true, isMobile: phone });
      test('manages exported files and reopens both archives after restart', async ({ page }) => {
        await exercise(page, mode, dark);
      });
    });
  }
}

async function expectEmptyDownloadStorage(page: Page) {
  const counts = await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('codex-switch.web.downloads.v1');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      const tx = db.transaction(['chunks', 'tasks']);
      return await Promise.all(['chunks', 'tasks'].map(store => new Promise<number>((resolve, reject) => {
        const request = tx.objectStore(store).count();
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      })));
    } finally { db.close(); }
  });
  expect(counts).toEqual([0, 0]);
}

test('a failed write leaves no download and retry stores independent library and sheet exports', async ({ page }) => {
  await preferences(page, 14, false);
  await startWeb(page, cloudStorage(new MapCatalog()));
  const map = await enterLibrary(page, 'web');
  await pickMap(page, await xmindFixture());
  await expect(map.locator('#map-name')).toHaveText(archiveName);
  const saved: string[] = [];
  page.on('download', download => saved.push(download.suggestedFilename()));
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      if (this.transaction.db.name === 'codex-switch.web.downloads.v1' && this.name === 'tasks') {
        IDBObjectStore.prototype.put = put;
        throw new DOMException('Fixture storage full', 'QuotaExceededError');
      }
      return put.apply(this, args);
    };
  });
  await map.locator('#export').click();
  await map.locator('#modal [data-action=exportRmind]').click();
  await expect(map.locator('#hint')).toContainText('无法读写文件');
  await screenshot(page, 'web-downloads-failed');
  expect(saved).toEqual([]);
  await expectEmptyDownloadStorage(page);
  const first = await save(page, 'exportRmind');
  await map.locator('[data-action=sheetMenu]').click();
  await map.locator('#menu [data-action=saveSheetAs]').click();
  const [sheet] = await Promise.all([page.waitForEvent('download'), map.locator('#modal .primary').click()]);
  await editTitle(page, '独立副本');
  await closeLibraryFile(page);
  await waitForFiles(page);
  await page.locator('.mind-map-rows [data-file] .mind-map-row').first().click({ button: 'right' });
  const [second] = await Promise.all([page.waitForEvent('download'),
    page.getByRole('menuitem', { name: '导出为 .rmind', exact: true }).click()]);
  expect(second.suggestedFilename()).toBe(first.name);
  expect((await readFile(await second.path())).equals(first.bytes)).toBe(false);
  await downloads(page, 'web');
  const { row, rows } = downloadRows(page, 'web');
  await expect(rows).toHaveCount(3);
  await expect(row(first.name)).toHaveCount(2);
  await screenshot(page, 'web-downloads-copies');
  await row(sheet.suggestedFilename()).getByRole('button', button('打开')).click();
  await expect(map.locator('#sheets button')).toHaveText(['产品路线']);
  await expect(map.locator('.me-root .text')).toHaveText(topicName);
});

if (process.env.MIND_MAP_WEBKIT) test('WebKit phone keeps exported files in Downloads', async () => {
  test.slow();
  const browser = await webkit.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 393, height: 810 }, isMobile: true, hasTouch: true });
    await exercise(page, 'phone', false, 'webkit-');
  } finally { await browser.close(); }
});
