import { devices, expect, test, webkit, type Locator, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { AttachmentBroker } from './lounge-attachments-support';
import { back, body, capture, Directory, frame, longPressNote, rows, startNotes, switchMode, title, visit }
  from './notes-support';

const original = '## 湖边晨跑\r\n\r\n周日 **七点** 出发，沿湖边慢跑。  \r\n带好水和毛巾。\r\n\r\n- [x] 定好闹钟\r\n';
const second = '带上相机，去东门看日出。';
const third = '傍晚在西门集合，沿步道散步。';
const files = [
  { name: '周日安排.MD', mimeType: 'text/markdown', buffer: Buffer.from('\ufeff' + original) },
  { name: '拍摄计划.markdown', mimeType: 'application/octet-stream', buffer: Buffer.from(second) },
];
const action = (page: Page, role: 'button' | 'menuitem', name: string) =>
  page.getByRole(role, { name: name + ' Markdown', exact: true });

async function pick(page: Page, target: Locator, selected = files) {
  const dialog = page.waitForEvent('filechooser', { timeout: 6000 });
  await target.click();
  const chooser = await dialog;
  expect(chooser.isMultiple()).toBe(true);
  await chooser.setFiles(selected);
}

async function exported(page: Page, target: Locator, name: string, content: string) {
  const download = page.waitForEvent('download', { timeout: 20_000 });
  await target.click();
  const file = await download;
  await expect(page.locator('.notes-notice')).toContainText('已加入下载管理');
  expect(file.suggestedFilename()).toBe(name);
  expect(await readFile(await file.path(), 'utf8')).toBe(content);
  return file.path();
}

test.use({ hasTouch: true });

test('table formatting preserves other tables, fenced samples and Windows line endings', async ({ page }) => {
  const storage = await startNotes(page, { mode: 'web', cloud: new Directory() });
  storage.offline = true;
  await visit(page, 'web');
  const table = '|Item|Cost|\r\n|---|---|\r\n|Tea|5|';
  const formatted = '| Item | Cost |\r\n| ---- | ---- |\r\n| Tea  | 5    |';
  const start = '出发  \r\n\r\n~~~md\r\n' + table + '\r\n~~~\r\n\r\n' + table + '\r\n\r\n';
  const end = '\r\n\r\n**收据**  \r\n留存\r\n';
  await pick(page, action(page, 'button', '导入'), [{
    name: '清单.md', mimeType: 'text/markdown', buffer: Buffer.from(start + table + end),
  }]);
  const tables = body(page).locator('table');
  await expect(tables).toHaveCount(2);
  await tables.last().locator('th').first().click({ button: 'right' });
  await frame(page).getByRole('menuitem', { name: '格式化表格源码' }).click();
  await expect(frame(page).locator('.vditor-tip--show')).toContainText('表格源码已格式化');
  await body(page).locator('strong').click();
  await page.keyboard.insertText('新');
  await expect(body(page).locator('strong')).toContainText('新');
  await body(page).press('Control+z');
  await expect(body(page).locator('strong')).toHaveText('收据');
  await exported(page, action(page, 'button', '导出'), '清单.md', start + formatted + end);
});

// Exercise the very first edit without waiting for the editor's delayed typing snapshot.
function editAsSoonAsReady() {
  if (window === window.top) return;
  const observer = new MutationObserver(() => {
    if (!document.querySelector('#note-word-count')) return;
    observer.disconnect();
    const target = Array.from(document.querySelectorAll<HTMLElement>('#editor [role=textbox]'))
      .find(element => element.getClientRects().length)!;
    const content = () => target instanceof HTMLTextAreaElement ? target.value : target.textContent;
    function replace(text: string) {
      target.focus();
      if (target instanceof HTMLTextAreaElement) {
        const start = target.value.indexOf('七点');
        target.setSelectionRange(start, start + 2);
      } else getSelection()!.selectAllChildren(target.querySelector('strong')!);
      document.execCommand('insertText', false, text);
    }
    const undo = document.querySelector<HTMLButtonElement>('[data-type=undo]')!;
    const redo = document.querySelector<HTMLButtonElement>('[data-type=redo]')!;
    replace('八点');
    const steps = [content()];
    undo.click();
    steps.push(content());
    redo.click();
    steps.push(content());
    undo.click();
    replace('九点');
    redo.click();
    steps.push(content());
    undo.click();
    steps.push(content());
    Reflect.set(window, 'firstEdits', steps);
  });
  observer.observe(document, { childList: true, subtree: true });
}

for (const mode of ['ir', 'wysiwyg', 'sv'] as const) {
  test(mode + ' keeps the first keystroke undoable and discards stale redo after a new edit', async ({ page }) => {
    const storage = await startNotes(page, { mode: 'web', cloud: new Directory() });
    storage.offline = true;
    await visit(page, 'web');
    await page.evaluate(value => localStorage.setItem('remoteai:notes:editor-mode', value), mode);
    await page.addInitScript(editAsSoonAsReady);
    await pick(page, action(page, 'button', '导入'), [files[0]]);
    const editor = frame(page);
    const field = editor.locator(mode === 'sv' ? '.vditor-sv' : '.vditor-' + mode + ' [contenteditable=true]').first();
    await expect(field).toBeVisible();
    expect(await field.evaluate(() => Reflect.get(window, 'firstEdits'))).toEqual(
      ['八点', '七点', '八点', '九点', '七点'].map(text => expect.stringContaining(text)));
    await exported(page, action(page, 'button', '导出'), '周日安排.md', original);
  });

  test(mode + ' exports the exact imported source after undoing the last edit', async ({ page }) => {
    const storage = await startNotes(page, { mode: 'web', cloud: new Directory() });
    storage.offline = true;
    await visit(page, 'web');
    await pick(page, action(page, 'button', '导入'), [files[0]]);
    await expect(body(page).locator('strong')).toHaveText('七点');
    if (mode !== 'ir') await switchMode(page, mode);
    const editor = frame(page);
    const field = editor.locator(mode === 'sv' ? '.vditor-sv' : '.vditor-' + mode + ' [contenteditable=true]').first();
    await field.press('Control+f');
    const query = editor.getByRole('searchbox');
    await query.fill('七点');
    await expect(editor.locator('#note-find output')).toHaveText('1 / 1');
    await query.press('Escape');
    await page.keyboard.insertText('八点');
    if (mode === 'sv') await expect(field).toHaveValue(/八点/);
    else await expect(field).toContainText('八点');
    await editor.locator('.vditor-toolbar [data-type=undo]').click();
    if (mode === 'sv') await expect(field).toHaveValue(/七点/);
    else await expect(field).toContainText('七点');
    await exported(page, action(page, 'button', '导出'), '周日安排.md', original);
    await field.press('Control+Shift+z');
    if (mode === 'sv') await expect(field).toHaveValue(/八点/);
    else await expect(field).toContainText('八点');
  });
}

async function roundTrip(page: Page, phone: boolean) {
  const mode = phone ? 'phone' : 'web';
  const storage = await startNotes(page, { mode, cloud: new Directory() });
  storage.offline = true;
  await visit(page, mode);
  await pick(page, action(page, 'button', '导入'), [files[0]]);
  await expect(body(page).locator('strong')).toHaveText('七点');
  await switchMode(page, 'sv', phone);
  const source = frame(page).locator('.vditor-sv');
  const updated = '# 日出\n\n' + second + '\n';
  await source.fill(updated);
  await title(page).fill('清晨.md');
  const saved = await exported(page, action(page, 'button', '导出'), '清晨.md', updated);
  if (phone) await back(page);
  const open = action(page, 'button', '导入');
  await pick(page, open, []);
  await expect(open).toBeEnabled();
  await expect(rows(page)).toHaveCount(1);
  await pick(page, open, [{ name: '清晨.md', mimeType: 'text/markdown', buffer: await readFile(saved) }]);
  await expect(title(page)).toHaveValue('清晨');
  await expect(source).toHaveValue(updated);
  await expect(frame(page).locator('.vditor-preview h1')).toHaveText('日出');
  await expect(frame(page).locator('.vditor-preview p')).toHaveText(second);
  await capture(page, mode + '-file-roundtrip');
  await back(page);
  await expect(rows(page)).toHaveCount(2);
}

test('a cancelled file dialog preserves the offline edit and its exported Markdown reopens', async ({ page }) => {
  await roundTrip(page, false);
});

if (process.env.NOTES_WEBKIT) test('iPhone WebKit imports, edits, exports and reopens an offline file', async () => {
  const browser = await webkit.launch();
  try {
    const page = await browser.newPage({ ...devices['iPhone 13'], locale: 'zh-CN', deviceScaleFactor: 1 });
    await roundTrip(page, true);
  } finally { await browser.close(); }
});

test('a list export fetches an uncached peer copy without opening it or changing the current note', async ({
  page, browser,
}) => {
  const peers = new AttachmentBroker();
  const cloud = new Directory();
  await startNotes(page, { mode: 'local', cloud, peers });
  await visit(page, 'local');
  await pick(page, action(page, 'button', '导入'), [files[1]]);
  await expect(body(page)).toContainText(second);
  await body(page).press('Control+s');
  await expect(page.locator('.notes-status')).toContainText('本机副本');
  const other = await browser.newPage();
  try {
    await startNotes(other, { mode: 'web', cloud, peers });
    await visit(other, 'web');
    const remote = rows(other).filter({ hasText: '拍摄计划' });
    await expect(remote).toContainText('其他设备');
    await pick(other, action(other, 'button', '导入'), [files[0]]);
    await expect(title(other)).toHaveValue('周日安排');
    await remote.click({ button: 'right' });
    await exported(other, action(other, 'menuitem', '导出'), '拍摄计划.md', second);
    await expect(remote).toContainText('其他设备');
    await expect(title(other)).toHaveValue('周日安排');
    await expect(body(other).locator('strong')).toHaveText('七点');
    expect(peers.recoveryRequests).toBe(1);
    expect(JSON.stringify(cloud.puts)).not.toMatch(/七点|日出/);
  } finally { await other.close(); }
});

for (const mode of ['local', 'remote', 'web', 'phone'] as const) {
  test(mode + ' imports separate files and exports the clicked note from both list gestures', async ({ page }) => {
    const phone = mode === 'phone';
    if (phone) await page.setViewportSize({ width: 393, height: 810 });
    const cloud = new Directory();
    await startNotes(page, { mode, cloud, dark: mode === 'remote' });
    await visit(page, mode);
    await pick(page, action(page, 'button', '导入'));
    await expect(title(page)).toHaveValue('周日安排');
    await expect(body(page).locator('strong')).toHaveText('七点');
    await capture(page, mode + '-import');
    await exported(page, action(page, 'button', '导出'), '周日安排.md', original);
    if (phone) await back(page);
    await expect(rows(page)).toHaveCount(2);
    const other = rows(page).filter({ hasText: '拍摄计划' });
    await other.click({ button: 'right' });
    await expect(action(page, 'menuitem', '导入')).toBeVisible();
    await action(page, 'menuitem', '导出').click({ trial: true, timeout: 5000 });
    await capture(page, mode + '-files-context');
    await exported(page, action(page, 'menuitem', '导出'), '拍摄计划.md', second);
    if (!phone) await expect(title(page)).toHaveValue('周日安排');
    await longPressNote(page, other);
    await capture(page, mode + '-files-long-press');
    await exported(page, action(page, 'menuitem', '导出'), '拍摄计划.md', second);
    await page.locator('.notes-notice').getByRole('button', { name: '查看' }).click();
    const tasks = page.locator('.download-workspace, .downloads-page').getByRole('article');
    await expect(tasks).toHaveCount(3);
    await expect(tasks.filter({ hasText: '拍摄计划.md' })).toHaveCount(2);
    await page.locator('.dw-back, .downloads-header button[aria-label="返回"]').click();
    if (!phone) await expect(title(page)).toHaveValue('周日安排');
    await longPressNote(page, other);
    await pick(page, action(page, 'menuitem', '导入'), [{ ...files[0], buffer: Buffer.from(third) }]);
    await expect(body(page)).toContainText(third);
    await body(page).press('Control+s');
    await expect.poll(() => cloud.entries.size).toBe(3);
    await visit(page, mode);
    await expect(body(page)).toContainText(third);
    await back(page);
    await expect(rows(page)).toHaveCount(3);
    await expect(rows(page).filter({ hasText: '周日安排' })).toHaveCount(2);
    expect(JSON.stringify(cloud.puts)).not.toMatch(/湖边晨跑|相机|步道/);
  });
}

async function drag(target: Locator, event: 'dragenter' | 'drop', name: string, text: string) {
  await target.evaluate((element, value) => {
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File([value.text], value.name, { type: 'text/markdown' }));
    const drag = new DragEvent(value.event, { dataTransfer, bubbles: true, cancelable: true });
    element.dispatchEvent(drag);
    if (!drag.defaultPrevented) throw new Error('The browser could open the file over the app.');
  }, { event, name, text });
}

for (const mode of ['web', 'phone'] as const) {
  test(mode + ' drops onto the list and the editor without overwriting the current document', async ({ page }) => {
    if (mode === 'phone') await page.setViewportSize({ width: 393, height: 810 });
    await startNotes(page, { mode, cloud: new Directory(), dark: true, size: 18 });
    await visit(page, mode);
    const list = page.locator('.notes-rows');
    await drag(list, 'dragenter', '拍摄计划.md', second);
    await expect(page.locator('.notes-drop')).toBeVisible();
    await capture(page, mode + '-drop');
    await drag(page.locator('.notes-drop'), 'drop', '拍摄计划.md', second);
    await expect(body(page)).toContainText(second);
    await drag(body(page), 'dragenter', '晚间散步.md', third);
    await capture(page, mode + '-drop-editor');
    await drag(body(page), 'drop', '晚间散步.md', third);
    await expect(title(page)).toHaveValue('晚间散步');
    await expect(body(page)).toContainText(third);
    await capture(page, mode + '-dropped');
    await drag(body(page), 'drop', '其他.pdf', 'ignored');
    await expect(page.locator('.notes-notice')).toContainText('.markdown');
    await expect(body(page)).toContainText(third);
    await capture(page, mode + '-drop-invalid');
    await back(page);
    await expect(rows(page)).toHaveCount(2);
    await rows(page).filter({ hasText: '拍摄计划' }).click();
    await expect(body(page)).toContainText(second);
  });
}
