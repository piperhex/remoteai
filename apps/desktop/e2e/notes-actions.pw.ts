import { devices, expect, test, webkit, type Page } from '@playwright/test';
import { replicaRecords } from './replica-support';
import { cloudStorage, preferences, startDesktop } from './mind-map-support';
import {
  back, body, capture, create, Directory, longPressNote, marker, name, noteMenuItems as choices, rows, startNotes,
  sync, title, visit,
} from './notes-support';

test.use({ hasTouch: true });

const original = '湖边散步';
const renamed = '湖边散步 · 拍摄清单';
const row = (page: Page, text: string) => rows(page).filter({ has: page.getByText(text, { exact: true }) });
const dialog = (page: Page) => page.getByRole('dialog');
const actions = (page: Page) => page.locator('.notes-file-menu').getByRole('menuitem');
const input = (page: Page) => dialog(page).getByRole('textbox', { name: '笔记标题' });
const save = (page: Page) => dialog(page).getByRole('button', { name: /保\s*存/ });
const action = (page: Page, name: string) =>
  page.locator('.notes-file-menu').getByRole('menuitem', { name, exact: true });

async function renameOther(page: Page, label: string) {
  await row(page, original).click({ button: 'right' });
  await expect(actions(page)).toHaveText(choices);
  await action(page, '重命名').click({ trial: true });
  await capture(page, label + '-right-click');
  await action(page, '重命名').click();
  await expect(input(page)).toBeFocused();
  await expect(input(page)).toHaveValue(original);
  expect(await input(page).evaluate((el: HTMLInputElement) => [el.selectionStart, el.selectionEnd]))
    .toEqual([0, original.length]);
  await expect(save(page)).toBeDisabled();
  await input(page).fill('   ');
  await expect(save(page)).toBeDisabled();
  await input(page).press('Escape');
  await expect(dialog(page)).toBeHidden();
  await longPressNote(page, row(page, original));
  await expect(actions(page)).toHaveText(choices);
  await capture(page, label + '-long-press');
  await action(page, '重命名').click();
  await expect(input(page)).toBeFocused();
  await input(page).fill(' ' + renamed + ' ');
  await input(page).dispatchEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, isComposing: true });
  await input(page).dispatchEvent('keyup', { key: 'Enter', code: 'Enter', keyCode: 13 });
  await expect(input(page)).toBeFocused();
  await capture(page, label + '-rename');
  await input(page).press('Enter');
  await expect(dialog(page)).toBeHidden();
  await expect(row(page, renamed)).toBeVisible();
  await capture(page, label + '-renamed');
}

async function deleteOther(page: Page, label: string) {
  await row(page, renamed).press('Shift+F10');
  await expect(actions(page)).toHaveText(choices);
  await action(page, '删除').click();
  await expect(dialog(page)).toContainText(renamed);
  await dialog(page).getByRole('button', { name: /取\s*消/ }).click();
  await expect(row(page, renamed)).toBeVisible();
  await longPressNote(page, row(page, renamed));
  await action(page, '删除').click();
  await expect(dialog(page)).toContainText(renamed);
  await expect(dialog(page)).not.toHaveClass(/-appear|-enter/);
  await expect(dialog(page)).toHaveCSS('opacity', '1');
  await capture(page, label + '-delete');
  await dialog(page).getByRole('button', { name: '删除笔记' }).click();
  await expect(rows(page)).toHaveCount(1);
  await expect(row(page, name)).toBeVisible();
  await capture(page, label + '-deleted');
}

for (const mode of ['local', 'remote', 'web', 'phone'] as const) {
  for (const dark of [false, true]) {
    test(mode + ' manages another note without switching editors ' + (dark ? 'dark' : 'light'), async ({ page }) => {
      const phone = mode === 'phone';
      const cloud = new Directory();
      const label = 'actions-' + mode + (dark ? '-dark-18' : '-light-14');
      await page.setViewportSize(phone ? { width: 393, height: 810 } : { width: dark ? 994 : 1320, height: 804 });
      await startNotes(page, { mode, dark, size: dark ? 18 : 14, cloud });
      await visit(page, mode);
      await create(page, original, '沿湖步行');
      const target = cloud.list().entries.find(entry => entry.title === original)!;
      if (phone) await back(page);
      await create(page);
      if (phone) await back(page);
      const editor = phone ? null : await page.locator('.notes-editor').elementHandle();
      const selected = () => body(page).evaluate(() => window.getSelection()?.toString());
      if (editor) {
        await body(page).press('Home');
        await body(page).press('Shift+ArrowRight');
        await expect.poll(selected).toBe(marker[0]);
      }
      await renameOther(page, label);
      if (editor) expect(await selected()).toBe(marker[0]);
      await sync(page);
      await expect.poll(() => cloud.entries.get(target.id)?.title).toBe(renamed);
      expect(cloud.entries.get(target.id)?.versionKey).toBe(target.versionKey);
      await deleteOther(page, label);
      await expect.poll(() => cloud.entries.get(target.id)?.deleted).toBe(true);
      if (editor) {
        expect(await editor.evaluate(node => node.isConnected)).toBe(true);
        expect(await selected()).toBe(marker[0]);
      } else await row(page, name).tap();
      await expect(title(page)).toHaveValue(name);
      await expect(body(page)).toContainText(marker);
      await visit(page, mode);
      await expect(title(page)).toHaveValue(name);
      await back(page);
      await expect(rows(page)).toHaveCount(1);
    });
  }
}

test('edits the selected title offline and closes its editor only after confirming deletion', async ({ page }) => {
  const storage = await startNotes(page, { mode: 'web', cloud: new Directory() });
  await visit(page, 'web');
  await create(page);
  storage.offline = true;
  await row(page, name).click({ button: 'right' });
  await action(page, '重命名').click();
  await input(page).fill(renamed);
  await save(page).click();
  await expect(title(page)).toHaveValue(renamed);
  await expect(body(page)).toContainText(marker);
  await sync(page);
  await expect(page.locator('.notes-notice')).toContainText('暂时无法同步');
  await visit(page, 'web');
  await expect(title(page)).toHaveValue(renamed);
  await expect(body(page)).toContainText(marker);
  await deleteSelected(page);
});

test('signed-out desktop can name an untitled note and remove it with a local warning', async ({ page }) => {
  await preferences(page, 14, false);
  const storage = cloudStorage();
  storage.signedOut = true;
  await startDesktop(page, storage, () => ({}));
  await visit(page, 'local');
  await page.locator('.notes-add').click();
  await body(page).click();
  await page.keyboard.insertText(marker);
  await expect(body(page)).toContainText(marker);
  await rows(page).first().click({ button: 'right' });
  await action(page, '重命名').click();
  await expect(input(page)).toBeFocused();
  await expect(input(page)).toHaveValue('未命名笔记');
  await page.keyboard.insertText(renamed);
  await input(page).press('Enter');
  await expect(title(page)).toHaveValue(renamed);
  await expect(page.locator('.notes-status')).toHaveText('已保存到本机');
  await visit(page, 'local');
  await expect(title(page)).toHaveValue(renamed);
  await expect(body(page)).toContainText(marker);
  await row(page, renamed).press('Shift+F10');
  await action(page, '删除').click();
  await expect(dialog(page)).toContainText('删除这篇笔记后将无法恢复');
  await expect(dialog(page)).not.toHaveClass(/-appear|-enter/);
  await capture(page, 'local-offline-delete');
  await dialog(page).getByRole('button', { name: '删除笔记' }).click();
  await expect(rows(page)).toHaveCount(0);
  // The row is removed optimistically. Wait for the local transaction before forcing a reload.
  await expect.poll(() => replicaRecords(page, 'notes')).toMatchObject([{ draft: { deleted: true } }]);
  await visit(page, 'local');
  await expect(rows(page)).toHaveCount(0);
});

async function deleteSelected(page: Page) {
  await row(page, renamed).click({ button: 'right' });
  await action(page, '删除').click();
  await expect(dialog(page)).toContainText(renamed);
  await dialog(page).getByRole('button', { name: '删除笔记' }).click();
  await expect(rows(page)).toHaveCount(0);
  await expect(page.locator('.notes-editor')).toHaveCount(0);
}

test('renames a remote-only note without a peer and preserves the original version key on retry', async ({ page }) => {
  const cloud = new Directory();
  cloud.seed(1);
  const [entry] = cloud.list().entries;
  const storage = await startNotes(page, { mode: 'web', cloud });
  await visit(page, 'web');
  await row(page, entry.title).click({ button: 'right' });
  await action(page, '重命名').click();
  await input(page).fill(renamed);
  storage.offline = true;
  await save(page).click();
  await expect(dialog(page).getByRole('alert')).toContainText('修改失败');
  await expect(input(page)).toHaveValue(renamed);
  storage.offline = false;
  await save(page).click();
  await expect(row(page, renamed)).toContainText('其他设备');
  expect(cloud.entries.get(entry.id)).toMatchObject({ title: renamed, versionKey: entry.versionKey });
  await expect(page.locator('.notes-editor')).toHaveCount(0);
  await deleteSelected(page);
  await expect.poll(() => cloud.entries.get(entry.id)?.deleted).toBe(true);
});

test('a background sync of the same draft keeps its rename dialog valid', async ({ page }) => {
  await page.clock.install();
  const cloud = new Directory();
  const storage = await startNotes(page, { mode: 'web', cloud });
  let notify: (() => void) | undefined;
  await page.routeWebSocket('wss://map.test/api/v1/client-updates', socket => {
    socket.onMessage(raw => {
      const frame = JSON.parse(String(raw));
      if (frame.type === 'ping') return socket.send(JSON.stringify({ type: 'pong' }));
      expect(frame.type).toBe('subscribe');
      expect(frame.topics).toContain('directories');
      socket.send(JSON.stringify({ type: 'ready', topics: frame.topics }));
      notify = () => socket.send(JSON.stringify({
        type: 'snapshot', topic: 'directories', data: { changed: ['notes'] },
      }));
    });
  });
  await visit(page, 'web');
  await expect.poll(() => Boolean(notify)).toBe(true);
  storage.offline = true;
  await page.locator('.notes-add').click();
  await title(page).fill(original);
  await body(page).click();
  await page.keyboard.insertText(marker);
  await expect(body(page)).toContainText(marker);
  await row(page, original).click({ button: 'right' });
  await action(page, '重命名').click();
  await expect(input(page)).toBeFocused();
  await input(page).fill(renamed);
  expect(cloud.entries.size).toBe(0);
  storage.offline = false;
  notify!();
  await expect(row(page, original)).toContainText('本机副本');
  const [published] = cloud.list().entries;
  await expect(input(page)).toHaveValue(renamed);
  await save(page).click();
  await expect(title(page)).toHaveValue(renamed);
  await expect(body(page)).toContainText(marker);
  await sync(page);
  await expect.poll(() => cloud.entries.get(published.id)?.title).toBe(renamed);
  expect(cloud.entries.get(published.id)?.versionKey).toBe(published.versionKey);
  expect(cloud.entries.size).toBe(1);
});

test('an open confirmation cannot rename or delete a newer version from another device', async ({ page }) => {
  const cloud = new Directory();
  cloud.seed(1);
  const [entry] = cloud.list().entries;
  await startNotes(page, { mode: 'web', cloud });
  await visit(page, 'web');
  for (const deleting of [false, true]) {
    const current = cloud.entries.get(entry.id)!;
    await row(page, current.title).click({ button: 'right' });
    await action(page, deleting ? '删除' : '重命名').click();
    await expect(dialog(page)).toBeVisible();
    if (!deleting) await input(page).fill(renamed);
    const incoming = { ...current, revision: current.revision + 1, title: current.title + ' · 更新' };
    cloud.entries.set(entry.id, incoming);
    // A background directory refresh can complete while the modal is blocking user interaction.
    await page.getByRole('button', { name: '同步笔记' }).evaluate(button => (button as HTMLButtonElement).click());
    await expect(row(page, incoming.title)).toBeVisible();
    if (deleting) await dialog(page).getByRole('button', { name: '删除笔记' }).click();
    else await save(page).click();
    await expect(dialog(page)).toBeHidden();
    await expect(page.locator('.notes-notice')).toContainText(deleting ? '未删除' : '修改失败');
    expect(cloud.puts).toHaveLength(0);
  }
});

if (process.env.NOTES_WEBKIT) test('iPhone WebKit can rename and confirm a long title from the list', async () => {
  const browser = await webkit.launch();
  try {
    const page = await browser.newPage({ ...devices['iPhone 13'], locale: 'zh-CN', deviceScaleFactor: 1 });
    const cloud = new Directory();
    cloud.seed(1);
    await startNotes(page, { mode: 'phone', cloud, dark: true, size: 18 });
    await visit(page, 'phone');
    const target = rows(page).first();
    await target.click({ button: 'right' });
    await expect(actions(page)).toHaveText(choices);
    await action(page, '重命名').tap({ trial: true });
    await capture(page, 'actions-webkit-menu');
    await action(page, '重命名').tap();
    await expect(input(page)).toBeFocused();
    const longTitle = '外出采风 · ' + '随身物品及路线'.repeat(17);
    await input(page).fill(longTitle);
    await capture(page, 'actions-webkit-rename');
    await save(page).tap();
    // The list can refresh before the rename dialog releases keyboard focus.
    await expect(dialog(page)).toHaveCount(0);
    await expect(target).toContainText(longTitle);
    await target.press('Shift+F10');
    await expect(actions(page)).toHaveText(choices);
    await action(page, '删除').tap();
    await expect(dialog(page)).toContainText(longTitle);
    await expect(dialog(page)).not.toHaveClass(/-appear|-enter/);
    await expect(dialog(page)).toBeInViewport({ ratio: .99 });
    await capture(page, 'actions-webkit-delete');
    await dialog(page).getByRole('button', { name: '删除笔记' }).tap();
    await expect(rows(page)).toHaveCount(0);
    await expect.poll(() => cloud.list().entries[0].deleted).toBe(true);
  } finally { await browser.close(); }
});
