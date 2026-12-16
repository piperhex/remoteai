import { devices, expect, test, webkit, type Locator, type Page } from '@playwright/test';
import {
  body, capture, create, Directory, frame, pasteMarkdown, plan, startNotes, switchMode, title, visit,
} from './notes-support';

test.use({ hasTouch: true });

const task = 'a' + '1'.repeat(54) + '2222222' + '1'.repeat(74)
  + '3333333' + '1'.repeat(65) + '4444444' + '1'.repeat(50);
const formats = [
  ['bold', '2222222', 'strong, b'], ['italic', '3333333', 'em, i'], ['strike', '4444444', 's, del, strike'],
];

async function selectText(input: Locator, selected: string, last = false) {
  await input.evaluate((editor, { text, last }) => {
    editor.focus();
    const find = (value: string) => last ? value.lastIndexOf(text) : value.indexOf(text);
    if (editor instanceof HTMLTextAreaElement) {
      const index = find(editor.value);
      if (index < 0) throw Error('Text missing');
      editor.setSelectionRange(index, index + text.length);
      return;
    }
    const nodes = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
    while (nodes.nextNode()) {
      const node = nodes.currentNode;
      const index = find(node.textContent!);
      if (index < 0) continue;
      window.getSelection()!.setBaseAndExtent(node, index, node, index + text.length);
      return;
    }
    throw Error('Text missing');
  }, { text: selected, last });
}

const words = [
  ['bold', '南门', 'strong', 'Control+b'],
  ['italic', '相机', 'em', 'Control+i'],
  ['strike', '雨伞', 's', 'Control+d'],
];

async function formatPlan(page: Page, phone: boolean) {
  const mode = phone ? 'phone' : 'local';
  await startNotes(page, { mode, cloud: new Directory() });
  await visit(page, mode);
  await create(page, undefined, plan);
  const input = body(page);
  for (const [action, text, tag, shortcut] of words) {
    await selectText(input, text);
    if (phone) await format(page, action, true);
    else await page.keyboard.press(shortcut);
    await expect(input.locator(tag)).toHaveText(text);
    expect(await input.evaluate(() => window.getSelection()?.toString())).toBe(text);
    // Each shortcut needs its own Vditor history entry before the next selection.
    if (!phone) await expect(frame(page).locator('[data-type=' + action + ']')).toHaveClass(/vditor-menu--current/);
  }
}

test('inline shortcuts support undo, redo and toggling the selected format', async ({ page }) => {
  await formatPlan(page, false);
  const toolbar = frame(page).locator('.vditor-toolbar');
  const input = body(page);
  await capture(page, 'local-ir-shortcuts');
  await page.keyboard.press('Control+z');
  await expect(input.locator('s')).toHaveCount(0);
  await expect(input.locator('em')).toHaveText('相机');
  await toolbar.locator('[data-type=redo]').click();
  await expect(input.locator('s')).toHaveText('雨伞');
  await selectText(input, '雨伞');
  await expect(toolbar.locator('[data-type=strike]')).toHaveClass(/vditor-menu--current/);
  await format(page, 'strike', false);
  await expect(input.locator('s')).toHaveCount(0);
  await switchMode(page, 'sv');
  await expect(frame(page).locator('.vditor-sv')).toHaveValue('明早九点从**南门**出发，带上*相机*和雨伞。\n');
});

if (process.env.NOTES_WEBKIT) test('iPhone WebKit applies formatting from the touch toolbar', async () => {
  const browser = await webkit.launch();
  try {
    const page = await browser.newPage({ ...devices['iPhone 13'], locale: 'zh-CN', deviceScaleFactor: 1 });
    await formatPlan(page, true);
    await capture(page, 'phone-ir-webkit');
  } finally { await browser.close(); }
});

async function format(page: Page, action: string, touch: boolean) {
  const toolbar = frame(page).locator('.vditor-toolbar');
  const button = toolbar.locator('[data-type=' + action + ']');
  if (!touch) return button.click();
  if (action === 'italic' || action === 'strike') await toolbar.locator('[data-type=more]').tap();
  await button.tap({ timeout: 5000 });
}

type HighlightMode = 'ir' | 'wysiwyg' | 'sv';
const editorInput = (page: Page, mode: HighlightMode) => mode === 'sv'
  ? frame(page).locator('.vditor-sv') : frame(page).locator('.vditor-' + mode + ' [contenteditable=true]').first();

async function highlightSelection(page: Page, mode: HighlightMode, phone: boolean, label: string) {
  const editor = frame(page);
  const input = editorInput(page, mode);
  const surface = mode === 'sv' ? editor.locator('.vditor-preview') : input;
  const button = editor.locator('.vditor-toolbar [data-type=highlight]');
  await expect(button).toHaveAttribute('aria-label', '高亮');
  await selectText(input, 'as', true);
  await format(page, 'highlight', phone);
  await expect(surface.locator('mark')).toHaveText('as');
  await expect(button).toHaveAttribute('aria-pressed', 'true');
  expect(await input.evaluate(el => el instanceof HTMLTextAreaElement
    ? el.value.slice(el.selectionStart, el.selectionEnd) : window.getSelection()?.toString())).toBe('as');
  await format(page, 'highlight', phone);
  await expect(surface.locator('mark')).toHaveCount(0);
  if (mode === 'sv') await expect(input).toHaveValue('asfsafasf\n');
  else await expect(input).toHaveText('asfsafasf');
  await format(page, 'undo', phone);
  await expect(surface.locator('mark')).toHaveText('as');
  await title(page).focus();
  await capture(page, label);
  if (mode !== 'sv') await switchMode(page, 'sv', phone);
  await expect(editorInput(page, 'sv')).toHaveValue('asfsaf==as==f\n');
  await expect(editor.locator('.vditor-preview mark')).toHaveText('as');
  await capture(page, label + '-source');
}

for (const [host, mode] of [
  ['local', 'ir'], ['remote', 'wysiwyg'], ['web', 'sv'], ['phone', 'ir'],
] as const) {
  test(host + ' ' + mode + ' highlights just the selected letters, toggles and reopens', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    const phone = host === 'phone';
    const dark = host === 'remote' || host === 'web';
    if (phone) await page.setViewportSize({ width: 320, height: 740 });
    else if (dark) await page.setViewportSize({ width: 994, height: 850 });
    await startNotes(page, { mode: host, dark, size: dark ? 18 : 14, cloud: new Directory() });
    await visit(page, host);
    await create(page, '阅读摘录', 'asfsafasf');
    if (mode !== 'ir') await switchMode(page, mode);
    await highlightSelection(page, mode, phone, 'highlight-' + host + '-' + mode);
    await editorInput(page, 'sv').press('Control+s');
    await expect(page.locator('.notes-status')).toContainText('本机副本');
    await page.reload();
    await visit(page, host);
    await expect(editorInput(page, 'sv')).toHaveValue('asfsaf==as==f\n');
    await switchMode(page, 'wysiwyg', phone);
    await expect(editorInput(page, 'wysiwyg').locator('mark')).toHaveText('as');
    expect(errors).toEqual([]);
  });
}

if (process.env.NOTES_WEBKIT) test('iPhone WebKit highlights and undoes text by touch', async () => {
  const browser = await webkit.launch();
  try {
    const page = await browser.newPage({ ...devices['iPhone 13'], locale: 'zh-CN', deviceScaleFactor: 1 });
    await startNotes(page, { mode: 'phone', dark: true, size: 18, cloud: new Directory() });
    await visit(page, 'phone');
    await create(page, '阅读摘录', 'asfsafasf');
    await highlightSelection(page, 'ir', true, 'highlight-webkit-dark');
  } finally { await browser.close(); }
});

for (const mode of ['ir', 'wysiwyg', 'sv'] as const) {
  test(mode + ' removes highlighting from only the selected part of a longer mark', async ({ page }) => {
    await startNotes(page, { mode: 'web', cloud: new Directory() });
    await visit(page, 'web');
    await create(page);
    await pasteMarkdown(page, '明早==九点南门集合==，请准时。');
    await expect(body(page).locator('mark')).toHaveText('九点南门集合');
    if (mode !== 'ir') await switchMode(page, mode);
    const input = editorInput(page, mode);
    const surface = mode === 'sv' ? frame(page).locator('.vditor-preview') : input;
    await selectText(input, '南门');
    await format(page, 'highlight', false);
    await expect(surface.locator('mark')).toHaveText(['九点', '集合']);
    if (mode !== 'sv') await switchMode(page, 'sv');
    await expect(editorInput(page, 'sv')).toHaveValue('明早==九点==南门==集合==，请准时。\n');
  });

  test(mode + ' starts a highlight at the caret and accepts typed text', async ({ page }) => {
    await startNotes(page, { mode: 'web', cloud: new Directory() });
    await visit(page, 'web');
    await create(page, '行内标记', '出发');
    if (mode !== 'ir') await switchMode(page, mode);
    const input = editorInput(page, mode);
    const surface = mode === 'sv' ? frame(page).locator('.vditor-preview') : input;
    await input.press('Control+Home');
    await input.press('End');
    await format(page, 'highlight', false);
    await page.keyboard.type('first');
    await expect(surface.locator('mark')).toHaveText('first');
    if (mode !== 'sv') await switchMode(page, 'sv');
    await expect(editorInput(page, 'sv')).toHaveValue('出发==first==\n');
  });

  test(mode + ' typing a highlight in a word only marks the enclosed letters', async ({ page }) => {
    await startNotes(page, { mode: 'local', cloud: new Directory() });
    await visit(page, 'local');
    await create(page, '行内标记', 'asfsaf');
    if (mode !== 'ir') await switchMode(page, mode);
    const input = editorInput(page, mode);
    const surface = mode === 'sv' ? frame(page).locator('.vditor-preview') : input;
    await input.press('Control+Home');
    await input.press('End');
    await page.keyboard.type('==as==f');
    await title(page).focus();
    await expect(surface.locator('mark')).toHaveText('as');
    if (mode !== 'sv') await switchMode(page, 'sv');
    await expect(editorInput(page, 'sv')).toHaveValue('asfsaf==as==f\n');
  });
}

test('highlight syntax works in cells, preserves inline code and ignores escaped delimiters', async ({ page }) => {
  await startNotes(page, { mode: 'web', cloud: new Directory() });
  await visit(page, 'web');
  await create(page);
  const code = '==保留原样==';
  await pasteMarkdown(page, [
    '阅读时留意==关键词==，按需补充说明。', '', '| 任务 | 状态 |', '| ---- | ---- |', '| 整理 **资料** | 待确认 |',
    '', '行内代码 `' + code + '`，转义 \\==文字==。', '',
    '~~~txt', code, '~~~', '',
  ].join('\n'));
  await expect(body(page).locator('mark')).toHaveText('关键词');
  await selectText(body(page), '待确认');
  await format(page, 'highlight', false);
  const bar = frame(page).locator('.note-table-toolbar');
  await bar.getByRole('button', { name: '居中' }).click();
  await bar.getByRole('button', { name: '更多' }).click();
  await frame(page).getByRole('menuitem', { name: '左移该列' }).click();
  await expect(body(page).locator('td').first().locator('mark')).toHaveText('待确认');
  await expect(body(page).locator('strong')).toHaveText('资料');
  await capture(page, 'highlight-web-table');
  await switchMode(page, 'sv');
  const markdown = await editorInput(page, 'sv').inputValue();
  for (const token of ['==关键词==', '==待确认==', '**资料**', '\\==文字==']) expect(markdown).toContain(token);
  await expect(frame(page).locator('.vditor-preview mark')).toHaveText(['关键词', '待确认']);
  await capture(page, 'highlight-web-table-source');
});

for (const [host, mode] of [
  ['local', 'ir'], ['remote', 'ir'], ['web', 'ir'], ['phone', 'ir'], ['local', 'sv'], ['web', 'wysiwyg'],
] as const) {
  test(host + ' ' + mode + ' renders inline formatting inside task items immediately', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    const phone = host === 'phone';
    if (phone) await page.setViewportSize({ width: 393, height: 810 });
    await startNotes(page, { mode: host, dark: host === 'remote', cloud: new Directory() });
    await visit(page, host);
    await create(page);
    const editor = frame(page);
    await pasteMarkdown(page, '## 今日计划\n\n- [ ] ' + task + '\n');
    await expect(body(page).locator('li')).toContainText('2222222');
    await title(page).focus();
    if (mode !== 'ir') await switchMode(page, mode);
    const source = editor.locator('.vditor-sv');
    const input = mode === 'sv' ? source : editor.locator('.vditor-' + mode + ' [contenteditable=true]').first();
    const preview = mode === 'sv' ? editor.locator('.vditor-preview') : input;
    await expect(preview.locator('li')).toContainText('2222222');
    for (const [action, text, tag] of formats) {
      await selectText(input, text);
      await format(page, action, phone);
      await expect(preview.locator(tag).filter({ hasText: text })).toBeVisible();
      if (mode === 'ir') expect(await input.evaluate(() => window.getSelection()?.toString())).toBe(text);
    }
    const item = preview.locator('li');
    await expect(item.locator('.vditor-ir__marker:visible')).toHaveCount(0);
    await capture(page, host + '-' + mode + '-inline');
    await title(page).focus();
    expect(await item.evaluate(el => {
      const copy = el.cloneNode(true) as HTMLElement;
      copy.querySelectorAll('.vditor-ir__marker').forEach(node => node.remove());
      return copy.textContent?.trim();
    })).toBe(task);
    expect(errors).toEqual([]);
  });
}
