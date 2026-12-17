import { devices, expect, test, webkit, type Locator, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { cloudStorage, preferences, startDesktop } from './mind-map-support';
import { body, capture, Directory, frame, startNotes, switchMode, title, visit, type Mode } from './notes-support';

const filename = '周末出行计划.md';
const first = '## 湖边晨跑\r\n\r\n周日上午 **七点** 集合，记得带相机 📷  \r\n';
const second = '# 行程变更\n\n改在东门集合。\n';
const manager = (page: Page) => page.locator('.download-workspace, .downloads-page');
const snapshots = (page: Page) => manager(page).getByRole('article', { name: filename, exact: true });
const notice = (page: Page) => page.locator('.notes-notice');
const view = (page: Page) => notice(page).getByRole('button', { name: '查看' });
const goBack = (page: Page) => manager(page).getByRole('button', { name: '返回', exact: true }).click();

async function importNote(page: Page, text: string) {
  const picker = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: '导入 Markdown' }).click();
  await (await picker).setFiles({ name: filename, mimeType: 'text/markdown', buffer: Buffer.from(text) });
  await expect(title(page)).toHaveValue('周末出行计划');
  await expect(body(page)).toBeVisible();
}

async function checkDownload(page: Page, button: Locator, expected: string) {
  const [file] = await Promise.all([page.waitForEvent('download', { timeout: 15_000 }), button.click()]);
  expect(file.suggestedFilename()).toBe(filename);
  expect(await readFile(await file.path(), 'utf8')).toBe(expected);
}

async function exportNote(page: Page, text: string, screenshot?: string) {
  await checkDownload(page, page.getByRole('button', { name: '导出 Markdown' }), text);
  await expect(notice(page)).toContainText('已加入下载管理');
  if (screenshot) await capture(page, screenshot + '-notice');
  await view(page).click();
  await expect(manager(page)).toBeVisible();
}

async function removeFirst(page: Page, phone: boolean) {
  const task = snapshots(page).first();
  if (phone) await task.getByRole('button', { name: '删除', exact: true }).click();
  else {
    await task.getByRole('button', { name: '文件操作：' + filename }).click();
    await page.locator('.dw-task-menu').getByRole('menuitem', { name: '删除' }).click();
  }
  await page.locator('.adm-dialog, .ant-modal-confirm').getByText(/^删\s*除$/).click();
}

async function checkCopies(page: Page, mode: Mode, dark: boolean, prefix = 'managed-note-') {
  const phone = mode === 'phone', browser = mode === 'web' || phone;
  const tag = prefix + mode + (dark ? '-dark-18' : '-light-14');
  await page.setViewportSize(phone ? { width: 393, height: 820 } :
    { width: dark ? 1000 : 1440, height: dark ? 760 : 940 });
  const cloud = new Directory();
  if (browser) await page.addInitScript(() => {
    Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true });
  });
  const storage = await startNotes(page, { mode, cloud, dark, size: dark ? 18 : 14 });
  storage.offline = true;
  await visit(page, mode);
  await importNote(page, first);
  await expect(body(page).locator('strong')).toHaveText('七点');
  await exportNote(page, first, tag);
  const tasks = snapshots(page);
  await expect(tasks).toHaveCount(1);
  await expect(tasks).toContainText('笔记');
  await expect(tasks).toContainText('已完成');
  await expect(tasks).toContainText(Buffer.byteLength(first) + ' B');
  await capture(page, tag + '-downloads');
  await goBack(page);
  await expect(body(page).locator('strong')).toHaveText('七点');
  await switchMode(page, 'sv', phone);
  const source = frame(page).locator('.vditor-sv');
  await source.fill(second);
  await source.press('Control+s');
  await expect(page.locator('.notes-status')).toContainText('已保存到本机');
  // A full page load recreates the download manager. The first export must survive it.
  await visit(page, mode);
  await expect(source).toHaveValue(second);
  await exportNote(page, second);
  await expect(tasks).toHaveCount(2);
  await expect(tasks.first()).toContainText(Buffer.byteLength(second) + ' B');
  await expect(tasks.last()).toContainText(Buffer.byteLength(first) + ' B');
  await capture(page, tag + '-copies');
  if (browser) {
    const save = (task: Locator) => task.getByRole('button', { name: '保存到设备' });
    await checkDownload(page, save(tasks.last()), first);
    await checkDownload(page, save(tasks.first()), second);
  }
  await removeFirst(page, phone);
  await expect(tasks).toHaveCount(1);
  await expect(tasks).toContainText(Buffer.byteLength(first) + ' B');
  await goBack(page);
  await expect(source).toHaveValue(second);
  expect(cloud.puts).toEqual([]);
}

test.use({ hasTouch: true });
for (const mode of ['local', 'remote', 'web', 'phone'] as const) {
  for (const dark of [false, true]) {
    test(mode + (dark ? ' dark' : ' light') + ' keeps separate Markdown downloads after editing and restart',
      async ({ page }) => checkCopies(page, mode, dark));
  }
}

if (process.env.NOTES_WEBKIT) test('iPhone WebKit can save the earlier Markdown from Downloads', async () => {
  const browser = await webkit.launch();
  try {
    const page = await browser.newPage({ ...devices['iPhone 13'], locale: 'zh-CN', deviceScaleFactor: 1 });
    await checkCopies(page, 'phone', false, 'managed-note-webkit-');
  } finally { await browser.close(); }
});

test('a saved note follows the UI language and opens its own Markdown even while offline', async ({ page }) => {
  const storage = await startNotes(page, { mode: 'web', cloud: new Directory() });
  storage.offline = true;
  await visit(page, 'web');
  await importNote(page, first);
  await exportNote(page, first);
  for (const [language, source] of [['en', 'Notes'], ['ja', 'ノート'], ['ru', 'Заметки'], ['zh', '笔记']]) {
    await page.evaluate(value => {
      const key = 'codex-switch.web.language.v1';
      localStorage.setItem(key, value);
      window.dispatchEvent(new StorageEvent('storage', { key, newValue: value }));
    }, language);
    await expect(snapshots(page).locator('.dw-source')).toHaveText(source);
    await expect(snapshots(page).locator('strong')).toHaveText(filename);
  }
  await snapshots(page).locator('.dw-open').click();
  const [tab] = await Promise.all([page.waitForEvent('popup'),
    page.getByRole('menuitem', { name: '在浏览器中打开', exact: true }).click()]);
  try {
    await expect(tab.locator('pre')).toHaveText(first.replaceAll('\r\n', '\n'));
    expect(await tab.evaluate(() => document.contentType)).toBe('text/plain');
  } finally { await tab.close(); }
});

test('phone can preview the downloaded Markdown inside the app', async ({ page }) => {
  await page.setViewportSize({ width: 393, height: 820 });
  await startNotes(page, { mode: 'phone', cloud: new Directory() });
  await visit(page, 'phone');
  await importNote(page, first);
  await exportNote(page, first);
  await snapshots(page).getByRole('button', { name: '打开', exact: true }).click();
  const preview = page.getByRole('menuitem', { name: '在内置浏览器中打开' });
  await expect(preview).toBeInViewport({ ratio: 1 });
  await capture(page, 'managed-note-phone-open');
  await preview.click();
  await expect(page.getByText('湖边晨跑', { exact: true })).toBeVisible();
  await expect(page.locator('strong').filter({ hasText: '七点' })).toBeVisible();
  await capture(page, 'managed-note-phone-preview');
});

test('signed-out desktop stores the UTF-8 document under the local download owner', async ({ page }) => {
  await preferences(page, 14, false);
  const storage = cloudStorage();
  storage.signedOut = true;
  const host = await startDesktop(page, storage, () => ({}));
  await visit(page, 'local');
  await importNote(page, first);
  await exportNote(page, first);
  await expect(snapshots(page)).toHaveCount(1);
  expect(host.size).toBe(1);
  const [{ task, bytes }] = [...host.values()];
  expect(task.source).toEqual({ owner: 'desktop-local', deviceId: 'notes',
    deviceName: '笔记', scope: 'computer', path: filename });
  expect(JSON.stringify(task)).not.toContain('相机');
  expect(bytes).toEqual(Buffer.from(first));
  await capture(page, 'managed-note-local-signed-out');
  await removeFirst(page, false);
  await expect(snapshots(page)).toHaveCount(0);
  expect(host.size).toBe(0);
  await goBack(page);
  await expect(body(page).locator('strong')).toHaveText('七点');
});

test('a failed storage write publishes nothing and an explicit retry creates a single copy', async ({ page }) => {
  await startNotes(page, { mode: 'web', cloud: new Directory() });
  await visit(page, 'web');
  await importNote(page, first);
  const downloads: string[] = [];
  page.on('download', file => downloads.push(file.suggestedFilename()));
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      if (this.transaction.db.name === 'codex-switch.web.downloads.v1' && this.name === 'chunks') {
        IDBObjectStore.prototype.put = put;
        throw new DOMException('Test quota', 'QuotaExceededError');
      }
      return put.apply(this, args);
    };
  });
  await page.getByRole('button', { name: '导出 Markdown' }).click();
  await expect(notice(page)).toContainText('导出失败');
  await expect(view(page)).toHaveCount(0);
  expect(downloads).toEqual([]);
  await expect(body(page).locator('strong')).toHaveText('七点');
  await exportNote(page, first);
  await expect(snapshots(page)).toHaveCount(1);
  expect(downloads).toEqual([filename]);
});

test('download capacity is enforced, and View only shows the active account’s copies', async ({ page }) => {
  await startNotes(page, { mode: 'web', cloud: new Directory() });
  await visit(page, 'web');
  await importNote(page, first);
  await exportNote(page, first);
  const metadata = await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('codex-switch.web.downloads.v1');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      const tasks = await new Promise((resolve, reject) => {
        const transaction = db.transaction('tasks', 'readwrite');
        const store = transaction.objectStore('tasks');
        const read = store.getAll();
        read.onsuccess = () => {
          const [task] = read.result;
          for (let i = 1; i < 500; i++) {
            store.put({ ...task, id: crypto.randomUUID(), name: 'other.md', size: 0, received: 0,
              source: { ...task.source, owner: 'other', path: 'other.md' } });
          }
        };
        transaction.oncomplete = () => resolve(read.result);
        transaction.onabort = () => reject(transaction.error);
      });
      return tasks;
    } finally { db.close(); }
  });
  expect(metadata).toEqual([expect.objectContaining({
    name: filename, status: 'completed', size: Buffer.byteLength(first), received: Buffer.byteLength(first),
    source: { owner: JSON.stringify(['https://map.test', 'alice@example.test']),
      deviceId: 'notes', deviceName: '笔记', path: filename, scope: 'computer' },
  })]);
  expect(JSON.stringify(metadata)).not.toContain('七点');
  await visit(page, 'web');
  await expect(body(page).locator('strong')).toHaveText('七点');
  await page.getByRole('button', { name: '导出 Markdown' }).click();
  await expect(notice(page)).toContainText('下载记录已满');
  await capture(page, 'managed-note-web-full');
  await view(page).click();
  await expect(manager(page).getByRole('article')).toHaveCount(1);
  await expect(snapshots(page)).toHaveCount(1);
  await removeFirst(page, false);
  await expect(snapshots(page)).toHaveCount(0);
  await goBack(page);
  await exportNote(page, first);
  await expect(snapshots(page)).toHaveCount(1);
});

for (const mode of ['local', 'web'] as const) {
  test(mode + ' accepts an empty Markdown document and saves a zero-byte download', async ({ page }) => {
    await startNotes(page, { mode, cloud: new Directory() });
    await visit(page, mode);
    await importNote(page, '');
    await exportNote(page, '');
    await expect(snapshots(page)).toHaveCount(1);
    await expect(snapshots(page)).toContainText('0 B');
    await expect(snapshots(page)).toContainText('已完成');
  });
}
