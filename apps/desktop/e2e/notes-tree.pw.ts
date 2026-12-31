import { devices, expect, test, webkit, type Locator, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import JSZip from 'jszip';
import { cloudStorage, preferences, startDesktop } from './mind-map-support';
import { replicaRecords } from './replica-support';
import { back, body, capture, Directory, startNotes, sync, title, visit, type Mode } from './notes-support';

test.use({ hasTouch: true });

const emptyTree = () => ({ revision: 0, folders: [], placements: [] });
const top = '旅行计划';
const child = '周末出行';
const other = '摄影资料';
const nested = '行程安排';
const active = '随手记';
const note = '湖边散步';
const content = '# 湖边散步\r\n\r\n带相机和雨伞。';
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const node = (page: Page, label: string) => page.getByRole('treeitem', { name: label, exact: true });
const row = (page: Page, label: string) => node(page, label).locator('.notes-row');
const menu = (page: Page) => page.locator('.notes-file-menu:visible');
const item = (page: Page, name: string) => menu(page).getByRole('menuitem', { name, exact: true });
const dialog = (page: Page) => page.getByRole('dialog');
const root = (page: Page) => page.locator('.notes-root');
const choices = ['新建笔记', '新建文件夹', '重命名', '导入 Markdown', '导出 ZIP', '删除'];

async function open(page: Page, label: string, action: string) {
  await row(page, label).click({ button: 'right' });
  await expect(menu(page).getByRole('menuitem')).toHaveText(choices);
  await item(page, action).click();
}

async function fillFolder(page: Page, name: string) {
  const field = dialog(page).getByRole('textbox', { name: '文件夹名称' });
  await expect(field).toBeFocused();
  await field.fill(name);
  await field.press('Enter');
  await expect(dialog(page)).toBeHidden();
  await expect(node(page, name)).toBeVisible();
}

async function createFolder(page: Page, name: string, parent?: string) {
  if (parent) await open(page, parent, '新建文件夹');
  else await button(page, '新建文件夹').click();
  await fillFolder(page, name);
}

async function importNotes(page: Page, phone: boolean) {
  const picking = page.waitForEvent('filechooser');
  await button(page, '导入 Markdown').click();
  const files = [[active, '记录想法'], [note, content], ['拍摄清单', '日出'], ['备忘', '']];
  await (await picking).setFiles(files.map(([name, text]) =>
    ({ name: name + '.md', mimeType: 'text/markdown', buffer: Buffer.from(text) })));
  await expect(title(page)).toHaveValue(active);
  await expect(body(page)).toContainText('记录想法');
  await sync(page);
  await expect(page.locator('.notes-status')).toContainText('本机副本');
  if (phone) await back(page);
}

async function center(element: Locator) {
  const box = (await element.boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

async function touch(page: Page, source: Locator, target?: Locator, label?: string) {
  const session = await page.context().newCDPSession(page);
  const start = await center(source);
  try {
    await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [start] });
    if (target) {
      const end = await center(target);
      for (const f of [.15, .45, .8, 1]) {
        const point = { x: start.x + (end.x - start.x) * f, y: start.y + (end.y - start.y) * f };
        await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [point] });
      }
      await expect(target).toHaveAttribute('data-chat-drop-active', 'true');
      if (label) await capture(page, label);
    } else await expect(menu(page).getByRole('menuitem')).toHaveText(choices);
  } finally {
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await session.detach();
  }
}

async function drag(page: Page, from: string, to: string, { phone, label }: { phone: boolean; label?: string }) {
  const target = to ? node(page, to) : root(page);
  if (phone) await touch(page, node(page, from).locator('.notes-grip'), target, label);
  else if (!label) await row(page, from).dragTo(target);
  else {
    await row(page, from).hover();
    await page.mouse.down();
    const { x, y } = await center(target);
    await page.mouse.move(x, y, { steps: 8 });
    await expect(target).toHaveAttribute('data-chat-drop-active', 'true');
    await capture(page, label);
    await page.mouse.up();
  }
  const depth = to ? Number(await target.getAttribute('aria-level')) + 1 : 1;
  await expect(node(page, from)).toHaveAttribute('aria-level', String(depth));
  await expect(page.locator('.notes-drag-preview')).toHaveCount(0);
}

async function expectZip(page: Page, label: string, mode: Mode) {
  const download = page.waitForEvent('download', { timeout: 20000 });
  await open(page, top, '导出 ZIP');
  const file = await download;
  expect(file.suggestedFilename()).toBe(top + '.zip');
  const bytes = await readFile(await file.path());
  const zip = await JSZip.loadAsync(bytes, { checkCRC32: true });
  expect(Object.keys(zip.files).sort()).toEqual([child + '/', child + '/' + note + '.md', '拍摄清单.md', '备忘.md'].sort());
  expect(await zip.file(child + '/' + note + '.md')!.async('string')).toBe(content);
  expect(await zip.file('拍摄清单.md')!.async('string')).toBe('日出');
  expect(await zip.file('备忘.md')!.async('string')).toBe('');
  await expect(page.locator('.notes-notice')).toContainText('已加入下载管理');
  await capture(page, label + '-exported');
  await page.locator('.notes-notice').getByRole('button', { name: '查看' }).click();
  const records = page.locator('.download-workspace, .downloads-page').getByRole('article');
  await expect(records).toHaveCount(1);
  await expect(records.first()).toContainText(top + '.zip');
  await capture(page, label + '-downloads');
  if (mode === 'web' || mode === 'phone') {
    const [copy] = await Promise.all([page.waitForEvent('download'),
      records.getByRole('button', { name: '保存到设备' }).click()]);
    expect(copy.suggestedFilename()).toBe(top + '.zip');
    expect(await readFile(await copy.path())).toEqual(bytes);
  }
  await page.locator('.dw-back, .downloads-header button[aria-label="返回"]').click();
}

async function folderMenu(page: Page, label: string) {
  await row(page, child).click({ button: 'right' });
  await expect(menu(page).getByRole('menuitem')).toHaveText(choices);
  await item(page, '重命名').click({ trial: true });
  await capture(page, label + '-right-click');
  await page.keyboard.press('Escape');
  await expect(menu(page)).toBeHidden();
  await touch(page, row(page, child));
  await item(page, '重命名').click({ trial: true });
  await capture(page, label + '-long-press');
  await item(page, '重命名').click();
  await fillFolder(page, nested);
  await row(page, nested).focus();
  await row(page, nested).press('Shift+F10');
  await item(page, '重命名').click();
  const field = dialog(page).getByRole('textbox');
  await expect(field).toBeFocused();
  await field.fill(child);
  await capture(page, label + '-rename');
  await field.press('Enter');
  await expect(dialog(page)).toBeHidden();
}

async function exerciseMoves(page: Page, label: string, phone: boolean) {
  await drag(page, note, child, { phone, label: label + '-drag' });
  await drag(page, '拍摄清单', top, { phone });
  await drag(page, '备忘', top, { phone });
  await drag(page, child, '', { phone, label: label + '-root' });
  await expect(node(page, note)).toHaveAttribute('aria-level', '2');
  await drag(page, child, top, { phone });
  await drag(page, note, '', { phone });
  await drag(page, note, child, { phone });
  await expect(node(page, note)).toHaveAttribute('aria-level', '3');
  if (!phone) {
    await row(page, top).dragTo(node(page, child));
    await expect(node(page, top)).toHaveAttribute('aria-level', '1');
  }
  await node(page, note).locator('.notes-grip').click();
  await expect(dialog(page).getByRole('button', { name: other })).toBeVisible();
  await expect(dialog(page)).not.toHaveClass(/-appear|-enter/);
  await capture(page, label + '-move');
  await dialog(page).getByRole('button', { name: /取\s*消/ }).click();
  await expect(dialog(page)).toBeHidden();
}

async function restoreExpansion(page: Page, mode: Mode, label: string) {
  await button(page, '收起全部').click();
  await expect(node(page, child)).toHaveCount(0);
  await capture(page, label + '-collapsed');
  await row(page, top).click();
  await expect(node(page, child)).toHaveAttribute('aria-expanded', 'false');
  await expect(node(page, note)).toHaveCount(0);
  const search = page.getByRole('searchbox');
  await search.fill('雨伞');
  await expect(node(page, note)).toHaveAttribute('aria-level', '3');
  await expect(node(page, other)).toHaveCount(0);
  await capture(page, label + '-search');
  await search.clear();
  await expect(node(page, note)).toHaveCount(0);
  await sync(page);
  await visit(page, mode);
  await expect(node(page, top)).toHaveAttribute('aria-expanded', 'true');
  await expect(node(page, child)).toHaveAttribute('aria-expanded', 'false');
  await expect(node(page, other)).toHaveAttribute('aria-expanded', 'false');
  if (mode !== 'phone') await expect(body(page)).toContainText('记录想法');
  await capture(page, label + '-restored');
  await button(page, '展开全部').click();
  await expect(node(page, note)).toBeVisible();
}

async function confirmRemoval(page: Page, label: string) {
  await open(page, top, '删除');
  await expect(dialog(page)).toContainText(top);
  await expect(dialog(page)).toContainText(/同步后.*所有设备.*此文件夹.*子文件夹和笔记.*无法撤销/);
  await expect(dialog(page)).not.toHaveClass(/-appear|-enter/);
  await capture(page, label + '-delete');
  await dialog(page).getByRole('button', { name: /取\s*消/ }).click();
  await expect(node(page, note)).toBeVisible();
  await open(page, top, '删除');
  await dialog(page).getByRole('button', { name: '删除文件夹' }).click();
  await expect(node(page, top)).toHaveCount(0);
  await expect(node(page, active)).toBeVisible();
  await expect(node(page, other)).toBeVisible();
}

async function removeFolder(page: Page, cloud: Directory, label: string) {
  await confirmRemoval(page, label);
  await expect.poll(() => cloud.list().entries.filter(entry => entry.deleted).length).toBe(3);
  await expect.poll(() => cloud.tree?.folders.length).toBe(1);
  await capture(page, label + '-deleted');
}

for (const mode of ['local', 'remote', 'web', 'phone'] as const) {
  for (const dark of [false, true]) {
    test(mode + ' nested notes, drag and export ' + (dark ? 'dark' : 'light'), async ({ page }) => {
      const phone = mode === 'phone';
      const cloud = new Directory();
      cloud.tree = emptyTree();
      const label = 'tree-' + mode + (dark ? '-dark-18' : '-light-14');
      await page.setViewportSize(phone ? { width: 393, height: 810 } : { width: dark ? 994 : 1320, height: 824 });
      if (mode === 'web' || phone) await page.addInitScript(() => {
        Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true });
      });
      await startNotes(page, { mode, cloud, dark, size: dark ? 18 : 14 });
      await visit(page, mode);
      await createFolder(page, top);
      await createFolder(page, child, top);
      await createFolder(page, other);
      await importNotes(page, phone);
      await folderMenu(page, label);
      const editor = phone ? null : await page.locator('.notes-editor').elementHandle();
      await exerciseMoves(page, label, phone);
      if (editor) expect(await editor.evaluate(el => el.isConnected)).toBe(true);
      await capture(page, label + '-expanded');
      await restoreExpansion(page, mode, label);
      await expect.poll(() => cloud.tree?.placements.length).toBe(3);
      await expectZip(page, label, mode);
      await removeFolder(page, cloud, label);
      if (!phone) await expect(title(page)).toHaveValue(active);
    });
  }
}

test('signed-in devices sync offline moves and deletions but keep expansion local', async ({ page, browser }) => {
  const cloud = new Directory();
  cloud.tree = emptyTree();
  const desktop = await startNotes(page, { mode: 'local', cloud });
  await visit(page, 'local');
  await importNotes(page, false);
  await expect.poll(() => cloud.list().entries.length).toBe(4);
  desktop.offline = true;
  await createFolder(page, top);
  await createFolder(page, child, top);
  await createFolder(page, other);
  await drag(page, note, child, { phone: false });
  await drag(page, '拍摄清单', top, { phone: false });
  await visit(page, 'local');
  await expect(node(page, note)).toHaveAttribute('aria-level', '3');
  await expect(body(page)).toContainText('记录想法');
  await expect(page.locator('.notes-notice')).toContainText('已保留本机更改');
  await capture(page, 'tree-sync-local-offline');
  expect(cloud.tree).toEqual(emptyTree());

  const phone = await browser.newPage({ viewport: { width: 393, height: 810 }, hasTouch: true });
  try {
    const mobile = await startNotes(phone, { mode: 'phone', cloud });
    await visit(phone, 'phone');
    await expect(node(phone, note)).toHaveAttribute('aria-level', '1');
    desktop.offline = false;
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await expect.poll(() => cloud.tree?.placements.length).toBe(2);
    await sync(phone);
    await expect(node(phone, top)).toHaveAttribute('aria-expanded', 'false');
    await expect(node(phone, note)).toHaveCount(0);
    await capture(phone, 'tree-sync-phone-collapsed');
    await button(phone, '展开全部').click();
    await expect(node(phone, note)).toHaveAttribute('aria-level', '3');
    await expect(node(phone, '拍摄清单')).toHaveAttribute('aria-level', '2');
    await row(phone, other).click();
    await expect(node(phone, other)).toHaveAttribute('aria-expanded', 'false');
    await capture(phone, 'tree-sync-phone-expanded');
    await deleteOffline(phone, mobile, cloud);
    await sync(page);
    await expect(node(page, top)).toHaveCount(0);
    await expect(page.getByRole('treeitem')).toHaveCount(3);
    await expect(node(page, other)).toHaveAttribute('aria-expanded', 'true');
    await expect(node(page, '备忘')).toBeVisible();
    await expect(body(page)).toContainText('记录想法');
    await capture(page, 'tree-sync-local-deleted');
  } finally { await phone.close(); }
});

async function deleteOffline(phone: Page, mobile: { offline?: boolean }, cloud: Directory) {
  mobile.offline = true;
  await confirmRemoval(phone, 'tree-sync-phone');
  await expect(phone.locator('.notes-notice')).toContainText('已保留本机更改');
  await visit(phone, 'phone');
  await expect(phone.locator('.notes-notice')).toContainText('已保留本机更改');
  await expect(node(phone, other)).toHaveAttribute('aria-expanded', 'false');
  await expect(node(phone, top)).toHaveCount(0);
  await expect(phone.getByRole('treeitem')).toHaveCount(3);
  await capture(phone, 'tree-sync-phone-offline-deleted');
  expect(cloud.list().entries.every(entry => !entry.deleted)).toBe(true);
  expect(cloud.tree?.placements).toHaveLength(2);
  mobile.offline = false;
  await phone.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect.poll(() => cloud.tree?.placements).toEqual([]);
  expect(cloud.tree?.folders.map(folder => folder.title)).toEqual([other]);
  expect(cloud.list().entries.filter(entry => entry.deleted)).toHaveLength(2);
}

test('signed-out desktop persists a tree, checks duplicates and deletes an open subtree', async ({ page }) => {
  await preferences(page, 14, false);
  const storage = cloudStorage();
  storage.signedOut = true;
  await startDesktop(page, storage, () => ({}));
  await visit(page, 'local');
  await createFolder(page, top);
  await createFolder(page, child, top);
  await open(page, top, '新建文件夹');
  const field = dialog(page).getByRole('textbox');
  await expect(field).toBeFocused();
  await field.fill(child);
  await expect(dialog(page)).toContainText('此位置已有同名文件夹');
  await expect(dialog(page).getByRole('button', { name: /保\s*存/ })).toBeDisabled();
  await capture(page, 'tree-local-offline-duplicate');
  await field.press('Escape');
  await expect(dialog(page)).toBeHidden();
  await open(page, child, '新建笔记');
  await title(page).fill(note);
  await body(page).click();
  await page.keyboard.insertText('离线笔记');
  await expect(body(page)).toContainText('离线笔记');
  await expect(node(page, note)).toHaveAttribute('aria-level', '3');
  await expect(page.locator('.notes-status')).toContainText('已保存到本机');
  await visit(page, 'local');
  await expect(node(page, note)).toHaveAttribute('aria-level', '3');
  await expect(body(page)).toContainText('离线笔记');
  await open(page, top, '删除');
  await expect(dialog(page)).toContainText('此文件夹及所有子文件夹和笔记都将被删除');
  await expect(dialog(page)).not.toHaveClass(/-appear|-enter/);
  await capture(page, 'tree-local-offline-delete');
  await dialog(page).getByRole('button', { name: '删除文件夹' }).click();
  await expect(page.locator('.notes-editor')).toHaveCount(0);
  // The tree updates immediately. Verify the note deletion on disk before forcing a page reload.
  await expect.poll(() => replicaRecords(page, 'notes')).toMatchObject([{ draft: { deleted: true } }]);
  await visit(page, 'local');
  await expect(page.getByRole('treeitem')).toHaveCount(0);
});

test('legacy Web keeps folder changes offline and publishes when the directory is upgraded', async ({ page }) => {
  const cloud = new Directory();
  const storage = await startNotes(page, { mode: 'web', cloud });
  await visit(page, 'web');
  await createFolder(page, top);
  await expect(page.locator('.notes-notice')).toContainText('文件夹结构仅保存在本机');
  await capture(page, 'tree-web-legacy');
  storage.offline = true;
  const pick = page.waitForEvent('filechooser');
  await open(page, top, '导入 Markdown');
  await (await pick).setFiles({ name: '行李.md', mimeType: 'text/markdown', buffer: Buffer.from('帐篷') });
  await expect(node(page, '行李')).toHaveAttribute('aria-level', '2');
  await expect(body(page)).toContainText('帐篷');
  await expect(page.locator('.notes-status')).not.toContainText('正在保存');
  await visit(page, 'web');
  await expect(node(page, top)).toBeVisible();
  await row(page, top).evaluate((el, data) => {
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File([data.content], data.note + '.md', { type: 'text/markdown' }));
    el.dispatchEvent(new DragEvent('drop', { dataTransfer, bubbles: true, cancelable: true }));
  }, { content, note });
  await expect(node(page, note)).toHaveAttribute('aria-level', '2');
  await expect(body(page)).toContainText('带相机和雨伞');
  await capture(page, 'tree-web-offline-import');
  cloud.tree = emptyTree();
  storage.offline = false;
  await sync(page);
  await expect.poll(() => cloud.tree?.placements.length).toBe(2);
  for (const entry of cloud.tree.placements) expect(entry.parentId).toBe(cloud.tree.folders[0].id);
  expect(JSON.stringify(cloud.list())).not.toContain('雨伞');
});

test('Web windows share local folder changes and expansion without a directory service', async ({ page }) => {
  const cloud = new Directory();
  const second = await page.context().newPage();
  for (const tab of [page, second]) {
    await startNotes(tab, { mode: 'web', cloud });
    await visit(tab, 'web');
  }
  await createFolder(page, top);
  await expect(node(second, top)).toBeVisible();
  await createFolder(second, child, top);
  await expect(node(page, child)).toHaveAttribute('aria-level', '2');
  await button(page, '收起全部').click();
  await expect(node(second, child)).toHaveCount(0);
  await expect(node(second, top)).toHaveAttribute('aria-expanded', 'false');
  await button(second, '展开全部').click();
  await expect(node(page, child)).toBeVisible();
  await second.close();
  await visit(page, 'web');
  await expect(node(page, child)).toHaveAttribute('aria-level', '2');
  expect(cloud.tree).toBeUndefined();
});

test('folder controls and actions switch languages offline without renaming user content', async ({ page }) => {
  const cloud = new Directory();
  cloud.tree = emptyTree();
  const storage = await startNotes(page, { mode: 'web', cloud });
  await visit(page, 'web');
  await createFolder(page, top);
  storage.offline = true;
  for (const [lang, label, create, expand, archive] of [
    ['en', 'Root', 'New folder', 'Expand all', 'Export ZIP'],
    ['ja', 'ルート', '新規フォルダー', 'すべて展開', 'ZIP でエクスポート'],
    ['ru', 'Корень', 'Новая папка', 'Развернуть всё', 'Экспорт в ZIP'],
    ['zh', '根目录', '新建文件夹', '展开全部', '导出 ZIP'],
  ]) {
    await page.evaluate(value => {
      const key = 'codex-switch.web.language.v1';
      localStorage.setItem(key, value);
      window.dispatchEvent(new StorageEvent('storage', { key, newValue: value }));
    }, lang);
    await expect(root(page)).toHaveText(label);
    await expect(button(page, create)).toBeVisible();
    await expect(button(page, expand)).toBeVisible();
    await row(page, top).click({ button: 'right' });
    await item(page, archive).click({ trial: true });
    await capture(page, 'tree-web-offline-' + lang);
    await page.keyboard.press('Escape');
    await expect(menu(page)).toHaveCount(0);
  }
});

test('hover opens a collapsed destination, Escape cancels and arrow keys traverse the tree', async ({ page }) => {
  const cloud = new Directory();
  cloud.tree = emptyTree();
  cloud.seed(1);
  await startNotes(page, { mode: 'remote', cloud });
  await visit(page, 'remote');
  await createFolder(page, top);
  await createFolder(page, child, top);
  await button(page, '收起全部').click();
  const source = row(page, '阅读记录 1');
  await source.hover();
  await page.mouse.down();
  const { x, y } = await center(node(page, top));
  await page.mouse.move(x, y, { steps: 6 });
  await expect(node(page, child)).toBeVisible();
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await expect(page.locator('.notes-drag-preview')).toHaveCount(0);
  await expect(node(page, '阅读记录 1')).toHaveAttribute('aria-level', '1');
  await row(page, top).press('ArrowRight');
  await expect(row(page, child)).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await expect(row(page, top)).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await expect(node(page, child)).toHaveCount(0);
  await page.keyboard.press('End');
  await expect(source).toBeFocused();
  await page.keyboard.press('Home');
  await expect(row(page, top)).toBeFocused();
});

if (process.env.NOTES_WEBKIT) test('iPhone WebKit moves a note and remembers its folder', async () => {
  const browser = await webkit.launch();
  try {
    const page = await browser.newPage({ ...devices['iPhone 13'], locale: 'zh-CN' });
    const cloud = new Directory();
    cloud.tree = emptyTree();
    await startNotes(page, { mode: 'phone', cloud });
    await visit(page, 'phone');
    await createFolder(page, top);
    await importNotes(page, true);
    await node(page, note).locator('.notes-grip').tap();
    await dialog(page).getByRole('button', { name: top }).tap();
    await dialog(page).getByRole('button', { name: '移动', exact: true }).tap();
    await expect(node(page, note)).toHaveAttribute('aria-level', '2');
    await capture(page, 'tree-webkit-expanded');
    await button(page, '收起全部').tap();
    await visit(page, 'phone');
    await expect(node(page, top)).toHaveAttribute('aria-expanded', 'false');
    await expect(node(page, note)).toHaveCount(0);
    await capture(page, 'tree-webkit-restored');
  } finally { await browser.close(); }
});
