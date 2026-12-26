import { expect, test, type Locator, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { action, dialog, drag, folder, menu, node, row, submit } from './library-gestures';
import { launchOptions, modes, sample, start, startupTimeout, type View } from './library-presentations-support';
import { child, other, top } from './library-support';
import { enterDiscovery, pressAndHold, startWeb, swipeToEnd } from './mind-map-support';

test.use({ launchOptions, hasTouch: true });

const deck = 'milestones.pptx';
const renamed = '春季发布会流程.pptx';
const fileCount = 20;
const defaultName = '未命名演示文稿.pptx';

async function checkMenu(page: Page, view: View, title: string) {
  const button = row(page, title);
  const actions = menu(page).getByRole('menuitem');
  await button.click({ button: 'right' });
  await actions.first().click({ trial: true });
  await expect(actions.first()).toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
  const items = await actions.allTextContents();
  expect(items).toEqual(expect.arrayContaining(['重命名', '删除']));
  await view.capture('mouse-menu');
  await page.keyboard.press('Escape');
  await expect(menu(page)).toBeHidden();
  await pressAndHold(page, button, actions.first());
  await expect(actions).toHaveText(items);
  await view.capture('touch-menu');
  await menu(page).getByRole('menuitem', { name: '重命名', exact: true }).click();
  await submit(page, renamed);
}

async function exerciseTree(page: Page, view: View) {
  const { phone, capture, search, save, importFile, list, back } = view;
  await folder(page, top);
  await folder(page, child, top);
  await folder(page, other);
  await importFile(sample);
  await expect(save).toBeEnabled({ timeout: startupTimeout });
  if (phone) await back.tap();
  await drag(page, deck, child, { phone });
  await checkMenu(page, view, deck);
  await expect(node(page, renamed)).toHaveAttribute('aria-level', '3');
  await list.getByRole('button', { name: '收起全部' }).click();
  await expect(node(page, renamed)).toBeHidden();
  await search.fill('未找到的文件');
  await expect(list.getByRole('treeitem')).toHaveCount(0);
  await capture('no-results');
  await search.fill('发布会流程');
  await expect(node(page, renamed)).toHaveAttribute('aria-level', '3');
  await expect(node(page, other)).toBeHidden();
  await capture('search');
  await search.clear();
  await expect(node(page, renamed)).toBeHidden();
  await list.getByRole('button', { name: '展开全部' }).click();
  await expect(node(page, renamed)).toBeInViewport({ ratio: .99 });
  await capture('tree');
  if (!phone) {
    await expect(view.filename).toHaveValue(renamed);
    await action(page, renamed, '关闭文件');
    await expect(view.host).toBeHidden();
  }
}

async function checkPanel(list: Locator, overflow: boolean) {
  const metrics = await list.evaluate(panel => ({
    gap: panel.parentElement!.getBoundingClientRect().right - panel.getBoundingClientRect().right,
    track: getComputedStyle(panel, '::-webkit-scrollbar-track').backgroundColor,
    width: getComputedStyle(panel, '::-webkit-scrollbar').width,
    gutter: Math.round(panel.getBoundingClientRect().width) - panel.clientWidth,
    button: getComputedStyle(panel, '::-webkit-scrollbar-button').display,
    border: getComputedStyle(panel, '::-webkit-scrollbar-thumb').borderLeftWidth,
    clip: getComputedStyle(panel, '::-webkit-scrollbar-thumb').backgroundClip,
    minimum: getComputedStyle(panel, '::-webkit-scrollbar-thumb').minHeight,
    overflow: panel.scrollHeight > panel.clientHeight,
    clipped: panel.scrollWidth > panel.clientWidth,
  }));
  expect(metrics).toEqual({
    gap: 0, track: 'rgba(0, 0, 0, 0)', width: '8px', gutter: overflow ? 8 : 0,
    button: 'none', border: '2px', clip: 'padding-box', minimum: '36px', overflow, clipped: false,
  });
}

// Copy one saved fixture in the browser's test profile so a long list only starts one editor.
async function populate(page: Page) {
  await page.evaluate(async count => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('remoteai-presentations');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = database.transaction(['presentations', 'files'], 'readwrite');
        const metadata = tx.objectStore('presentations');
        const contents = tx.objectStore('files');
        const cursor = metadata.openCursor();
        cursor.onsuccess = () => {
          const first = cursor.result!;
          const scope = (first.primaryKey as string[])[0];
          const body = contents.get(first.primaryKey);
          body.onsuccess = () => {
            for (let i = 1; i < count; i++) {
              const id = crypto.randomUUID();
              const name = '季度汇报 ' + i + '.pptx';
              metadata.add({ ...first.value, name, id, updated: first.value.updated - i * 3600000 }, [scope, id]);
              contents.add(body.result, [scope, id]);
            }
          };
        };
        tx.oncomplete = () => resolve();
        tx.onabort = tx.onerror = () => reject(tx.error);
      });
    } finally { database.close(); }
  }, fileCount);
}

async function scrollToLast(page: Page, view: View) {
  const tree = view.list.getByRole('tree');
  const last = node(page, '季度汇报 ' + (fileCount - 1) + '.pptx');
  await expect(tree.getByRole('treeitem')).toHaveCount(fileCount);
  await checkPanel(tree, true);
  await view.capture('overflow');
  if (view.phone) await swipeToEnd(page, tree);
  else {
    await tree.hover();
    await page.mouse.wheel(0, 6000);
  }
  await expect(last).toBeInViewport({ ratio: .98 });
  await view.capture('end');
  await last.locator('.notes-row').click();
  await expect(view.save).toBeEnabled({ timeout: startupTimeout });
  await expect(view.host.locator('.presentation-navigation span')).toHaveText('1 / 2');
  if (view.phone) return;
  await expect(last).toBeInViewport({ ratio: .98 });
  const offset = await tree.evaluate(element => element.scrollTop);
  expect(offset).toBeGreaterThan(0);
  const toggle = view.host.locator('button[aria-expanded]');
  await toggle.tap();
  await expect(tree).toBeHidden();
  await toggle.tap();
  await expect(last).toHaveAttribute('aria-selected', 'true');
  await expect(last).toBeInViewport({ ratio: .98 });
  expect(await tree.evaluate(element => element.scrollTop)).toBe(offset);
}

for (const mode of modes) test.describe('presentation list ' + mode, () => {
  if (mode === 'phone') test.use({ viewport: { width: 393, height: 820 }, isMobile: true });
  test('organizes files with the same folder tree, menus and search as workbooks', async ({ page }) => {
    const view = await start(page, mode, { large: mode === 'remote' || mode === 'phone' });
    await exerciseTree(page, view);
    await enterDiscovery(page, mode);
    await view.entry.click();
    await expect(node(page, renamed)).toHaveAttribute('aria-level', '3');
    await row(page, renamed).click();
    await expect(view.save).toBeEnabled({ timeout: startupTimeout });
    await expect(view.filename).toHaveValue(renamed);
    await expect(view.host.locator('.presentation-navigation span')).toHaveText('1 / 2');
    await view.back.click();
    const [download] = await Promise.all([page.waitForEvent('download'), action(page, renamed, '导出 .pptx')]);
    expect(download.suggestedFilename()).toBe(renamed);
    expect(await readFile(await download.path())).toEqual(await readFile(sample));
    await action(page, renamed, '删除');
    await expect(dialog(page)).toContainText(renamed);
    await dialog(page).locator('.ant-btn-primary').click({ trial: true });
    await view.capture('delete');
    await dialog(page).locator('.ant-btn-primary').click();
    await expect(node(page, renamed)).toHaveCount(0);
    await expect(node(page, child)).toBeVisible();
  });

  for (const dark of [false, true]) for (const large of [false, true]) {
    const label = (dark ? 'dark' : 'light') + (large ? ' 18' : ' 14');
    test('scrolls to the last file at ' + label, async ({ page }) => {
      const view = await start(page, mode, { large, dark, captureEntry: true });
      await view.importFile(sample);
      await expect(view.save).toBeEnabled({ timeout: startupTimeout });
      await view.back.click();
      await expect(node(page, deck)).toBeVisible();
      await checkPanel(view.list.getByRole('tree'), false);
      await view.capture('fits');
      await populate(page);
      await enterDiscovery(page, mode);
      await view.entry.click();
      await scrollToLast(page, view);
    });
  }
});

for (const mode of ['local', 'remote', 'web'] as const) {
  test(mode + ' protects edits while switching presentations and reopens the saved slides', async ({ page }) => {
    const { capture, importFile, save, create, host, frame, filename, back, list } = await start(page, mode);
    await importFile(sample);
    await expect(save).toBeEnabled({ timeout: startupTimeout });
    await create.click();
    await expect(filename).toHaveValue(defaultName);
    await expect(save).toBeEnabled({ timeout: startupTimeout });
    await frame.getByRole('button', { name: '新建幻灯片', exact: true }).first().click();
    await expect(host.locator('.presentation-navigation span')).toHaveText('2 / 2');
    await row(page, deck).click();
    await expect(dialog(page)).toBeVisible();
    await capture('switch');
    await dialog(page).getByRole('button', { name: '取消' }).click();
    await expect(node(page, defaultName)).toHaveAttribute('aria-selected', 'true');
    await expect(host.locator('.presentation-navigation span')).toHaveText('2 / 2');
    await row(page, deck).click();
    await dialog(page).getByRole('button', { name: '保存', exact: true }).click();
    await expect(node(page, deck)).toHaveAttribute('aria-selected', 'true');
    await expect(save).toBeEnabled({ timeout: startupTimeout });
    await expect(frame.locator('.pptxv-para:visible').filter({ hasText: 'Milestones' }).first()).toBeVisible();
    await row(page, defaultName).click();
    await expect(filename).toHaveValue(defaultName);
    await expect(save).toBeEnabled({ timeout: startupTimeout });
    await expect(host.locator('.presentation-navigation span')).toHaveText('1 / 2');
    await capture('switched');
    await host.getByRole('button', { name: '收起文件列表' }).click();
    await expect(list).toBeHidden();
    await back.click();
    await expect(list).toBeVisible();
    await expect(node(page, defaultName)).toHaveAttribute('aria-selected', 'false');
  });
}

test('web keeps retry available after the first library read fails', async ({ page }) => {
  const { capture, entry, library, open } = await start(page, 'web');
  await page.addInitScript(() => {
    const original = indexedDB.open.bind(indexedDB);
    indexedDB.open = (name, version) => {
      if (name !== 'remoteai-presentations') return original(name, version);
      indexedDB.open = original;
      throw new DOMException('Storage not available', 'UnknownError');
    };
  });
  await enterDiscovery(page, 'web');
  await entry.click();
  const notice = library.getByRole('alert');
  await expect(notice).toContainText('无法读取本机的演示文稿');
  await expect(open).toBeDisabled();
  await expect(notice.getByRole('button')).toHaveCount(1);
  await capture('retry');
  await notice.getByRole('button', { name: '重试' }).click();
  await expect(open).toBeEnabled();
  await expect(notice).toBeHidden();
});

test('web blocks renaming from the file list until a pending snapshot is saved', async ({ page }) => {
  const { importFile, save, filename, create } = await start(page, 'web');
  await importFile(sample);
  await expect(save).toBeEnabled({ timeout: startupTimeout });
  // Delay a single request on the host side, keeping the real editor and data store in the loop.
  await page.evaluate(() => {
    const original = MessagePort.prototype.postMessage;
    MessagePort.prototype.postMessage = function (message: unknown, ...rest: unknown[]) {
      const send = () => Reflect.apply(original, this, [message, ...rest]);
      if (!message || typeof message !== 'object' || !('type' in message) || message.type !== 'snapshot') {
        return send();
      }
      MessagePort.prototype.postMessage = original;
      window.addEventListener('continue-presentation-save', send, { once: true });
    };
  });
  await filename.fill(renamed);
  await save.click();
  await expect(create).toBeDisabled();
  await row(page, deck).press('F2');
  await expect(dialog(page)).toBeHidden();
  await page.evaluate(() => window.dispatchEvent(new Event('continue-presentation-save')));
  await expect(save).toBeEnabled();
  await expect(node(page, renamed)).toHaveAttribute('aria-selected', 'true');
  await row(page, renamed).press('F2');
  await expect(dialog(page).getByRole('textbox')).toHaveValue(renamed);
});

test('web prevents an older open presentation from overwriting another window', async ({ page, context }) => {
  const { capture, filename, importFile, save, host, library, back } = await start(page, 'web');
  await importFile(sample);
  await expect(save).toBeEnabled({ timeout: startupTimeout });
  await filename.fill('本页草稿.pptx');
  const other = await context.newPage();
  try {
    await startWeb(other);
    await enterDiscovery(other, 'web');
    await other.getByRole('button', { name: 'PPT 演示文稿', exact: true }).click();
    await action(other, deck, '重命名');
    await submit(other, renamed);
    await expect(node(other, renamed)).toBeVisible();
    await expect(library.getByRole('alert')).toContainText('已在其他窗口更改或删除');
    await save.click();
    await expect(save).toBeEnabled();
    await expect(library.getByRole('alert')).toContainText('已在其他窗口更改或删除');
    await expect(filename).toHaveValue('本页草稿.pptx');
    await expect(host.locator('.presentation-bar [role=status]')).toHaveText('未保存');
    await capture('conflict');
    await back.click();
    await dialog(page).getByRole('button', { name: '放弃修改' }).click();
    await row(page, renamed).click();
    await expect(save).toBeEnabled({ timeout: startupTimeout });
    await expect(filename).toHaveValue(renamed);
  } finally { await other.close(); }
});

test('web restores a collapsed list across phone and desktop widths without replacing the editor', async ({ page }) => {
  const { capture, importFile, save, host, list } = await start(page, 'web', { large: true });
  await importFile(sample);
  await expect(save).toBeEnabled({ timeout: startupTimeout });
  await host.getByRole('button', { name: '下一页' }).click();
  const count = host.locator('.presentation-navigation span');
  await expect(count).toHaveText('2 / 2');
  const frame = await host.locator('iframe').elementHandle();
  const toggle = host.locator('button[aria-expanded]');
  await toggle.click();
  await expect(list).toBeHidden();
  await page.context().setOffline(true);
  for (const [language, name] of [
    ['en', 'Expand file list'], ['ja', 'ファイル一覧を展開'], ['ru', 'Развернуть список файлов'],
    ['unavailable', '展开文件列表'],
  ]) {
    await page.evaluate(value => {
      const key = 'codex-switch.web.language.v1';
      localStorage.setItem(key, value);
      window.dispatchEvent(new StorageEvent('storage', { key, newValue: value }));
    }, language);
    await expect(toggle).toHaveAccessibleName(name);
    await capture('offline-' + language);
  }
  await page.context().setOffline(false);
  await page.setViewportSize({ width: 393, height: 820 });
  await expect(toggle).toHaveCount(0);
  await expect(list).toBeHidden();
  await expect(count).toHaveText('2 / 2');
  await capture('resize-phone');
  await page.setViewportSize({ width: 861, height: 820 });
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(node(page, deck)).toHaveAttribute('aria-selected', 'true');
  await expect(count).toHaveText('2 / 2');
  expect(await frame.evaluate(element => element.isConnected)).toBe(true);
  await capture('resize-desktop');
});
