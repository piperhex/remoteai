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

async function selectText(input: Locator, selected: string) {
  await input.evaluate((editor, text) => {
    editor.focus();
    if (editor instanceof HTMLTextAreaElement) {
      const index = editor.value.indexOf(text);
      if (index < 0) throw Error('Text missing');
      editor.setSelectionRange(index, index + text.length);
      return;
    }
    const nodes = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
    while (nodes.nextNode()) {
      const node = nodes.currentNode;
      const index = node.textContent!.indexOf(text);
      if (index < 0) continue;
      window.getSelection()!.setBaseAndExtent(node, index, node, index + text.length);
      return;
    }
    throw Error('Text missing');
  }, selected);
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
  if (action !== 'bold') await toolbar.locator('[data-type=more]').tap();
  await button.tap({ timeout: 5000 });
}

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
