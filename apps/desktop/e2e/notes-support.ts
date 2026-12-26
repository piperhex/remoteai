import { expect, type Locator, type Page } from '@playwright/test';
import { enterDiscovery } from './mind-map-support';
import { startLibrary, type Mode, type Options } from './replica-support';

export { Directory, type Mode } from './replica-support';
export const startNotes = (page: Page, options: Options) => startLibrary('notes', page, options);
export const entry = (page: Page) => page.getByRole('button', { name: '笔记', exact: true });
export const frame = (page: Page) => page.frameLocator('.notes-editor');
export const body = (page: Page) => frame(page).locator('.vditor-ir [contenteditable=true]').first();
export const rows = (page: Page) => page.locator('.notes-row');
export const noteMenuItems = ['引用到 Agent Hub', '重命名', '导入 Markdown', '导出 Markdown', '删除'];
export const title = (page: Page) => page.locator('.notes-name');
export const sync = (page: Page) => page.getByRole('button', { name: '同步笔记' }).last().click();
export { closeLibraryFile as back } from './library-navigation';
export const marker = '旅行手记';
export const name = '周末出行计划';
export const plan = '明早九点从南门出发，带上相机和雨伞。';

export async function capture(page: Page, name: string, showCaret = false) {
  await expect(page.locator('.adm-toast-mask')).toHaveCount(0);
  await page.screenshot({
    path: '../../.codex-tmp/notes/screenshots/' + name + '.png', animations: 'disabled',
    caret: showCaret ? 'initial' : 'hide',
    style: showCaret ? '[contenteditable], textarea, input { caret-animation: manual; }' : undefined,
  });
}

export async function longPressNote(page: Page, row: Locator) {
  const menu = page.locator('.notes-file-menu');
  await expect(menu).toBeHidden();
  const box = (await row.boundingBox())!;
  const session = await page.context().newCDPSession(page);
  try {
    await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [
      { x: box.x + box.width / 2, y: box.y + box.height / 2 },
    ] });
    await expect(menu.getByRole('menuitem', { name: '导入 Markdown' })).toBeVisible();
  } finally {
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await session.detach();
  }
  await menu.getByRole('menuitem', { name: '导出 Markdown' }).click({ trial: true, timeout: 5000 });
}

export async function expectNoteInsets(page: Page) {
  const workspace = await page.locator('.notes-workspace').boundingBox();
  const editor = await page.locator('.notes-editor').boundingBox();
  expect(editor!.x).toBeCloseTo(workspace!.x, 0);
  expect(editor!.width).toBeCloseTo(workspace!.width, 0);
  const content = frame(page).locator('.vditor-reset:visible, .vditor-sv:visible');
  const fields = [title(page), ...await content.all()];
  expect(fields.length).toBeGreaterThan(1);
  for (const field of fields) {
    const padding = await field.evaluate(el => {
      const style = getComputedStyle(el);
      const panel = el.parentElement!;
      const parentLeft = panel.getBoundingClientRect().left + panel.clientLeft;
      const box = el.getBoundingClientRect();
      const split = el.matches('.vditor-sv') ? panel.querySelector('.note-splitter') : null;
      const divider = split?.getClientRects()[0];
      // Split panes can be fractional pixels wide, while clientWidth rounds to a whole pixel.
      const rightInset = panel.offsetWidth - panel.clientWidth - panel.clientLeft;
      const parentRight = panel.getBoundingClientRect().right - rightInset;
      const right = divider && divider.left > box.left ? divider.left : parentRight;
      const left = box.left - parentLeft + parseFloat(style.paddingLeft);
      return [left, right - box.right + parseFloat(style.paddingRight)];
    });
    expect(padding[0]).toBeCloseTo(16, 0);
    expect(padding[1]).toBeCloseTo(16, 0);
  }
}

export async function switchMode(page: Page, next: 'ir' | 'wysiwyg' | 'sv', touch = false) {
  const editor = frame(page);
  // Wait until Vditor has finished rebuilding selection and toolbar state after a mode change.
  await expect(editor.locator('.vditor-hint:visible')).toHaveCount(0);
  for (const selector of ['[data-type=edit-mode]', '[data-mode=' + next + ']']) {
    const target = editor.locator(selector);
    if (touch) await target.tap({ timeout: 5000 });
    else await target.click({ timeout: 5000 });
  }
  await expect(editor.locator('.vditor-' + next).first()).toBeVisible();
}

export async function pasteMarkdown(page: Page, text: string) {
  await body(page).click();
  await page.keyboard.press('Control+a');
  await body(page).evaluate((el, md) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', md);
    el.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }));
  }, text);
}

export async function visit(page: Page, mode: Mode, screenshot?: string) {
  await enterDiscovery(page, mode);
  await entry(page).scrollIntoViewIfNeeded();
  if (screenshot) await capture(page, screenshot);
  await entry(page).click();
  await expect(page.locator('.notes-add:enabled, .notes-mobile .notes-name')).toBeVisible({ timeout: 15000 });
}

export async function create(page: Page, noteTitle = name, text = marker) {
  await page.locator('.notes-add').click();
  await title(page).fill(noteTitle);
  await expect(body(page)).toBeVisible({ timeout: 15_000 });
  await body(page).click();
  await page.keyboard.insertText(text);
  await expect(body(page)).toContainText(text);
  await page.keyboard.press('Control+s');
  await expect(page.locator('.notes-status')).toContainText('本机副本', { timeout: 10_000 });
}
