import { devices, expect, test, webkit, type Locator, type Page } from '@playwright/test';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';
import { body, capture, frame, switchMode, title, visit, type Mode } from './notes-support';
import { readNote, rich, source, stats, writing } from './notes-reading-support';

test.use({ hasTouch: true, launchOptions: testBrowserLaunchOptions({
  args: ['--blink-settings=caretBrowsingEnabled=true'], ignoreDefaultArgs: ['--hide-scrollbars'],
}) });

function findControls(page: Page) {
  const panel = frame(page).getByRole('dialog', { name: '查找' });
  return { query: panel.getByRole('searchbox'), count: panel.locator('output') };
}

async function checkWritingKeys(page: Page, mode: Mode, label: string) {
  const input = body(page);
  const phone = mode === 'phone';
  const panel = frame(page).getByRole('dialog', { name: '写作模式' });
  const focus = panel.getByRole('switch', { name: '专注模式' });
  const typewriter = panel.getByRole('switch', { name: '打字机模式' });
  await input.locator('p').first().click();
  await page.keyboard.press('End');
  await page.keyboard.press('F8');
  await writing(page).hover();
  await expect(input.locator('h1')).toHaveCSS('opacity', '0.48');
  await page.keyboard.press('F9');
  await expect(input).toBeFocused();
  await expect.poll(() => input.evaluate(el => {
    const view = el.getBoundingClientRect();
    const line = getSelection()!.getRangeAt(0).getBoundingClientRect();
    return Math.abs(line.top + line.height / 2 - view.top - view.height / 2);
  })).toBeLessThan(3);
  await writing(page).click();
  await expect(focus).toBeChecked();
  await expect(typewriter).toBeChecked();
  await expect(focus).toHaveAttribute('aria-keyshortcuts', 'F8');
  await expect(typewriter).toHaveAttribute('aria-keyshortcuts', 'F9');
  await expect(panel.locator('kbd:visible')).toHaveText(phone ? [] : ['F8', 'F9']);
  await capture(page, 'keys-' + label + '-modes', true);
  await page.keyboard.press('F8');
  await expect(focus).not.toBeChecked();
  await expect(typewriter).toBeChecked();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+Slash');
  await expect(source(page)).toBeVisible();
  await source(page).press('F8');
  await source(page).press('F9');
  await page.keyboard.press('Control+Slash');
  await expect(rich(page)).toBeVisible();
  await writing(page).click();
  await expect(focus).not.toBeChecked();
  await expect(typewriter).toBeChecked();
  await page.keyboard.press('Escape');
  await rich(page).press('F9');
  await expect(writing(page)).not.toHaveClass(/note-selected/);
}

async function checkFindKeys(page: Page, label: string) {
  const { query, count } = findControls(page);
  const code = rich(page).locator('[data-type=code-block]');
  await expect(code).toBeVisible();
  expect(await code.evaluate(el => getComputedStyle(el, '::before').display)).toBe('none');
  await rich(page).press('F3');
  await expect(query).toBeFocused();
  await query.fill('河畔书店');
  await expect(count).toHaveText('1 / 2');
  await expect(count).toHaveAccessibleName('当前匹配 1 / 2');
  await query.press('F3');
  await expect(count).toHaveText('2 / 2');
  await expect(count).toHaveAccessibleName('当前匹配 2 / 2');
  await capture(page, 'keys-' + label + '-find', true);
  for (const shortcut of ['Shift+F3', 'Control+Shift+g', 'Meta+Shift+g']) {
    await query.press(shortcut);
    await expect(count).toHaveText('1 / 2');
    await query.press('Meta+g');
    await expect(count).toHaveText('2 / 2');
  }
  await query.press('Escape');
  await expect(rich(page)).toBeFocused();
  expect(await rich(page).evaluate(() => getSelection()?.toString())).toBe('河畔书店');
}

async function checkKeys(page: Page, mode: Mode, label = String(mode)) {
  const dark = mode === 'remote' || mode === 'phone';
  const verify = await readNote(page, { mode, dark, size: dark ? 18 : 14, width: mode === 'remote' ? 994 : undefined });
  await checkWritingKeys(page, mode, label);
  await checkFindKeys(page, label);
  if (mode === 'phone') {
    await page.keyboard.press('Shift+F3');
    await expect(findControls(page).count).toHaveText('1 / 2');
    const dialog = frame(page).getByRole('dialog', { name: '查找' });
    await dialog.getByRole('button', { name: '关闭' }).tap();
    await expect(frame(page).getByRole('button', { name: '查找', exact: true })).toBeFocused();
  }
  verify();
}

async function checkUndoSelection(page: Page, label: string) {
  const input = rich(page);
  const { query, count } = findControls(page);
  const command = label === 'webkit' ? 'Meta' : 'Control';
  await input.locator('p').first().click();
  await page.keyboard.press(command + '+f');
  await query.fill('河畔书店');
  await query.press('F3');
  await expect(count).toHaveText('2 / 2');
  await query.press('Escape');
  await page.keyboard.insertText('夜航图书馆');
  await expect(input).toContainText('夜航图书馆');
  await page.keyboard.press(command + '+z');
  await expect(input).toBeFocused();
  await expect(stats(page).locator('bdi')).toHaveText('4 / 170');
  expect(await input.evaluate(() => getSelection()?.toString())).toBe('河畔书店');
  await expect(frame(page).locator('#note-current-section')).toHaveText('路上随想');
  await capture(page, 'keys-' + label + '-undo', true);
  await page.keyboard.insertText('渡口集市');
  await page.keyboard.press(command + '+Shift+z');
  await expect(input.locator('[data-type=code-block]')).toContainText('渡口集市');
  await expect(input.locator('table')).toContainText('河畔书店');
  await expect(input).not.toContainText('夜航图书馆');
}

for (const mode of ['local', 'remote', 'web', 'phone'] as const) {
  test(mode + ' preserves text on navigation and restores the selected code on undo', async ({ page }) => {
    await checkKeys(page, mode);
    await checkUndoSelection(page, mode);
  });
}

if (process.env.NOTES_WEBKIT) test('iPhone WebKit accepts an external keyboard', async () => {
  const browser = await webkit.launch();
  try {
    const page = await browser.newPage({ ...devices['iPhone 13'], locale: 'zh-CN', deviceScaleFactor: 1 });
    await checkKeys(page, 'phone', 'webkit');
    await checkUndoSelection(page, 'webkit');
    const input = rich(page);
    await input.locator('p').first().click();
    await page.keyboard.insertText('夜航图书馆');
    await checkRedo(input, 'Meta+Shift+z');
  } finally { await browser.close(); }
});

if (process.env.NOTES_WEBKIT) test('WebKit can find text before the first tap in the note', async () => {
  const browser = await webkit.launch();
  try {
    const page = await browser.newPage({ ...devices['iPhone 13'], locale: 'zh-CN', deviceScaleFactor: 1 });
    const verify = await readNote(page, { mode: 'phone' });
    const { query, count } = findControls(page);
    const input = body(page);
    await input.press('Meta+f');
    await expect(query).toBeFocused();
    await query.fill('河畔书店');
    await query.press('Shift+F3');
    await expect(count).toHaveText('2 / 2');
    await query.press('Escape');
    await expect(input).toBeFocused();
    expect(await input.evaluate(() => getSelection()?.toString())).toBe('河畔书店');
    await input.press('F3');
    await expect(count).toHaveText('1 / 2');
    await input.locator('p').first().tap();
    await expect(query).toBeHidden();
    verify();
  } finally { await browser.close(); }
});

async function checkRedo(input: Locator, shortcut: string, selection?: string) {
  await expect(input).toContainText('夜航图书馆');
  await input.press(shortcut.startsWith('Meta') ? 'Meta+z' : 'Control+z');
  await expect(input).not.toContainText('夜航图书馆');
  if (selection) expect(await input.evaluate(() => getSelection()?.toString())).toBe(selection);
  await input.press(shortcut);
  await expect(input).toContainText('夜航图书馆');
}

for (const mode of ['ir', 'wysiwyg'] as const) {
  test(mode + ' resumes search after Escape and redoes only the edited code match', async ({ page }) => {
    const verify = await readNote(page, { mode: 'local' });
    if (mode !== 'ir') await switchMode(page, mode);
    const input = mode === 'ir' ? body(page) : rich(page);
    const { query, count } = findControls(page);
    await input.press('Control+f');
    await query.fill('河畔书店');
    await expect(count).toHaveText('1 / 2');
    await query.press('Escape');
    await input.press('F3');
    await expect(count).toHaveText('2 / 2');
    await query.press('Escape');
    await input.press('Shift+F3');
    await expect(count).toHaveText('1 / 2');
    await query.press('Control+g');
    await query.press('Escape');
    await expect(stats(page).locator('bdi')).toHaveText('4 / 170');
    verify();
    await page.keyboard.insertText('夜航图书馆');
    await input.press('Control+z');
    await expect(stats(page).locator('bdi')).toHaveText('4 / 170');
    const section = frame(page).locator('#note-current-section');
    const top = await input.evaluate(el => el.scrollTop);
    await stats(page).click();
    const details = frame(page).getByRole('dialog', { name: '字数统计' });
    await expect(section).toHaveText('路上随想');
    await expect(details.locator('tbody tr').first().locator('td')).toHaveText(['4', '170']);
    await page.keyboard.press('Escape');
    await expect(input).toBeFocused();
    expect(await input.evaluate(() => getSelection()?.toString())).toBe('河畔书店');
    await writing(page).click();
    const modes = frame(page).getByRole('dialog', { name: '写作模式' });
    await modes.getByRole('button', { name: '关闭' }).click();
    await expect(input).toBeFocused();
    expect(await input.evaluate(() => getSelection()?.toString())).toBe('河畔书店');
    await expect.poll(() => input.evaluate(el => el.scrollTop)).toBe(top);
    await expect(section).toHaveText('路上随想');
    await page.keyboard.insertText('夜航图书馆');
    for (const key of ['Control+Shift+z', 'Meta+Shift+z', 'Control+y']) {
      await checkRedo(input, key, '河畔书店');
    }
    await switchMode(page, 'sv');
    const text = source(page);
    await expect(text).toHaveValue(/const stops = \["老码头", "夜航图书馆"\]/);
    await expect(text).toHaveValue(/09:00\s*\|\s*河畔书店/);
    await text.press('Control+s');
    await visit(page, 'local');
    await expect(text).toHaveValue(/夜航图书馆/);
  });
}

test('undo selects the last word again after typing over a search match', async ({ page }) => {
  const prefix = '明早九点从南门出发，带上相机和雨伞。';
  await readNote(page, { mode: 'phone', markdown: prefix + 'Weekend' });
  const input = body(page);
  const { query } = findControls(page);
  await input.press('Control+f');
  await query.fill('Weekend');
  await query.press('Escape');
  const selected = () => input.evaluate(() => getSelection()?.toString());
  expect(await selected()).toBe('Weekend');
  // Send real keydown events. insertText alone skips the first caret marker.
  await page.keyboard.type('X');
  const undoReplacement = async () => {
    await expect(input.locator('p')).toHaveText(prefix + 'X');
    await page.keyboard.press('Control+z');
    await expect(input.locator('p')).toHaveText(prefix + 'Weekend');
    expect(await selected()).toBe('Weekend');
    await expect(stats(page).locator('bdi')).toHaveText('1 / 18');
  };
  await undoReplacement();
  await page.keyboard.press('Control+y');
  await undoReplacement();
  await page.keyboard.type('Y');
  await page.keyboard.press('Control+y');
  await expect(input.locator('p')).toHaveText(prefix + 'Y');
});

for (const mode of ['ir', 'wysiwyg'] as const) {
  test(mode + ' restores a backward selection starting at the first character', async ({ page }) => {
    await readNote(page, { mode: 'web' });
    if (mode === 'wysiwyg') await switchMode(page, mode);
    const input = mode === 'ir' ? body(page) : rich(page);
    const line = input.locator('p').first();
    await line.click();
    await line.evaluate(el => {
      const start = [...el.childNodes].find(node => node.textContent?.startsWith('今天'))!;
      getSelection()!.setBaseAndExtent(start, 2, start, 0);
    });
    const section = frame(page).locator('#note-current-section');
    await expect(section).toHaveText('城市漫步手记');
    const changes = await section.evaluateHandle(el => {
      const seen: string[] = [];
      const observer = new MutationObserver(() => seen.push(el.textContent ?? ''));
      observer.observe(el, { childList: true, characterData: true, subtree: true });
      return { observer, seen };
    });
    await page.keyboard.type('X');
    await expect(line).toContainText('X沿着河岸走');
    await page.keyboard.press('Control+z');
    await expect(line).toContainText('今天沿着河岸走');
    expect(await input.evaluate(() => {
      const selection = getSelection()!;
      const range = selection.getRangeAt(0);
      return [selection.toString(), selection.focusNode === range.startContainer
        && selection.focusOffset === range.startOffset];
    })).toEqual(['今天', true]);
    expect(await changes.evaluate(async ({ observer, seen }) => {
      await new Promise<number>(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      observer.disconnect();
      return seen;
    })).toEqual([]);
    await changes.dispose();
    await page.keyboard.insertText('明天');
    await expect(line).toContainText('明天沿着河岸走');
    await expect(line.locator('strong')).toHaveText('带上相机');
  });
}

test('undo restores a selection across bold formatting without losing the markup', async ({ page }) => {
  await readNote(page, { mode: 'local', markdown: '准备带上**相机**和一把雨伞。' });
  await switchMode(page, 'wysiwyg');
  const line = rich(page).locator('p');
  await line.click();
  await line.evaluate(el => {
    const start = [...el.childNodes].find(node => node.textContent?.includes('带上'))!;
    const end = [...el.childNodes].find(node => node.textContent?.includes('和一把'))!;
    getSelection()!.setBaseAndExtent(start, start.textContent!.indexOf('带上'), end, 3);
  });
  expect(await line.evaluate(() => getSelection()?.toString())).toBe('带上相机和一把');
  await page.keyboard.type('X');
  await expect(line).toHaveText('准备X雨伞。');
  await page.keyboard.press('Control+z');
  expect(await line.evaluate(() => getSelection()?.toString())).toBe('带上相机和一把');
  await expect(line.locator('strong')).toHaveText('相机');
  await page.keyboard.insertText('带上');
  await expect(line).toHaveText('准备带上雨伞。');
});

test('F3 in a new blank paragraph finds the closest match on either side', async ({ page }) => {
  const markdown = Array(3).fill('周末带上**相机**和水。').join('\n\n');
  await readNote(page, { mode: 'web', markdown });
  const { query, count } = findControls(page);
  const input = body(page);
  await input.press('Control+f');
  await query.fill('带上相机和水');
  await query.press('F3');
  await expect(count).toHaveText('2 / 3');
  await query.press('Escape');
  await input.locator('p').nth(1).click();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await expect(input.locator('p')).toHaveCount(4);
  await page.keyboard.press('F3');
  await expect(count).toHaveText('3 / 3');
  await query.press('Escape');
  await input.locator('p').nth(2).click();
  await page.keyboard.press('Shift+F3');
  await expect(count).toHaveText('2 / 3');
});

test('a selection in highlighted code keeps its exact occurrence after the preview replaces it', async ({ page }) => {
  const markdown = ['before', '', '```js', 'const word = "word";', 'console.log(word)', '```', ''].join('\n');
  const verify = await readNote(page, { mode: 'web', markdown });
  const { query, count } = findControls(page);
  const input = body(page);
  await input.press('Control+f');
  await query.fill('word');
  await query.press('Shift+F3');
  await expect(count).toHaveText('3 / 3');
  await query.press('Escape');
  await input.press('Control+f');
  await expect(count).toHaveText('3 / 3');
  await query.press('Escape');
  await input.press('Shift+F3');
  await expect(count).toHaveText('2 / 3');
  await query.press('Escape');
  await input.press('F3');
  await expect(count).toHaveText('3 / 3');
  verify();
});

test('rapidly reopening search releases each selection once and leaves the editor usable', async ({ page }) => {
  const verify = await readNote(page, { mode: 'web', markdown: '河水，河风，河岸。\n' });
  const input = body(page);
  const { query, count } = findControls(page);
  await input.press('Control+f');
  await query.fill('河');
  await expect(count).toHaveText('1 / 3');
  const results = await input.evaluate(el => {
    const panel = document.querySelector<HTMLDialogElement>('#note-find')!;
    const press = (target: Element, key: string) =>
      target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    const matches: string[] = [];
    for (let i = 0; i < 4; i++) {
      if (i) press(el, 'F3');
      matches.push(panel.querySelector('output')!.textContent);
      press(panel.querySelector('input')!, 'Escape');
    }
    return matches;
  });
  expect(results).toEqual(['1 / 3', '2 / 3', '3 / 3', '1 / 3']);
  await expect(frame(page).getByRole('button', { name: '查找', exact: true })).toHaveAttribute('aria-expanded', 'false');
  await page.keyboard.press('F3');
  await expect(count).toHaveText('2 / 3');
  await query.press('Escape');
  await expect(input).toBeFocused();
  verify();
});

test('Ctrl+G formats inline code in the document and advances only inside find', async ({ page }) => {
  await readNote(page, { mode: 'web', markdown: '一段文字和另一段文字。\n' });
  const editor = frame(page);
  const input = body(page);
  const { query, count } = findControls(page);
  const mac = await input.evaluate(() => /Mac/.test(navigator.platform));
  const shortcut = mac ? 'Meta+g' : 'Control+g';
  await expect(editor.locator('[data-type=inline-code]')).toHaveAttribute('aria-label', mac ? /⌘G/ : /Ctrl\+G/);
  await input.press('Control+f');
  await query.fill('文字');
  await query.press(shortcut);
  await expect(count).toHaveText('2 / 2');
  await query.press('Escape');
  await input.press(shortcut);
  await expect(query).toBeHidden();
  await expect(input.locator('p code')).toHaveText('文字');
  await switchMode(page, 'sv');
  await expect(source(page)).toHaveValue('一段文字和另一段`文字`。\n');
});

test('custom search navigation bindings still run from the document', async ({ page }) => {
  const verify = await readNote(page, { mode: 'web' });
  const editor = frame(page);
  await editor.locator('[data-type=edit-mode]').click();
  await editor.getByRole('button', { name: '自定义快捷键' }).click();
  const settings = editor.getByRole('dialog', { name: '自定义快捷键' });
  await settings.locator('[data-action=toggle]').press('Control+Shift+g');
  await settings.getByRole('button', { name: '保存', exact: true }).click();
  await body(page).press('Control+Shift+g');
  await expect(source(page)).toBeVisible();
  await expect(findControls(page).query).toBeHidden();
  await source(page).press('Shift+F3');
  await expect(findControls(page).query).toBeFocused();
  verify();
});

test('source search follows the caret and both redo shortcuts share one history', async ({ page }) => {
  const verify = await readNote(page, { mode: 'web', markdown: '河水，河风，河岸。\n' });
  await switchMode(page, 'sv');
  const field = source(page);
  const { query, count } = findControls(page);
  await field.press('Control+f');
  await query.fill('河');
  await query.press('Escape');
  await field.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(2, 2));
  await field.press('F3');
  await expect(count).toHaveText('2 / 3');
  await query.press('Escape');
  await field.press('F3');
  await expect(count).toHaveText('3 / 3');
  await query.press('Escape');
  await field.press('F3');
  await expect(count).toHaveText('1 / 3');
  await query.press('Escape');
  await field.press('Shift+F3');
  await expect(count).toHaveText('3 / 3');
  await query.press('Escape');
  verify();
  await page.keyboard.insertText('湖');
  for (const key of ['Control+Shift+z', 'Meta+Shift+z', 'Control+y']) {
    await field.press('Control+z');
    await expect(field).toHaveValue('河水，河风，河岸。\n');
    await expect(field).toHaveJSProperty('selectionStart', 6);
    await expect(field).toHaveJSProperty('selectionEnd', 7);
    await field.press(key);
    await expect(field).toHaveValue('河水，河风，湖岸。\n');
  }
});

test('undo and redo follow the layout on QWERTZ and work without Latin letters', async ({ page }) => {
  await readNote(page, { mode: 'web', markdown: '沿着河岸。\n' });
  const input = body(page);
  await input.locator('p').click();
  await page.keyboard.press('End');
  await page.keyboard.insertText('看日出。');
  const undo = '沿着河岸。';
  const redo = undo + '看日出。';
  await expect(input.locator('p')).toHaveText(redo);
  for (const [code, key, shiftKey, expected] of [
    ['KeyY', 'z', false, undo], ['KeyZ', 'y', false, redo],
    ['KeyY', 'z', false, undo], ['KeyY', 'Z', true, redo],
    ['KeyZ', 'я', false, undo], ['KeyY', 'н', false, redo],
    ['KeyZ', 'я', false, undo], ['KeyZ', 'Я', true, redo],
  ] as const) {
    await input.dispatchEvent('keydown', { code, key, shiftKey, ctrlKey: true });
    await expect(input.locator('p')).toHaveText(expected);
  }
});

test('writing keys respect modifiers, composition, held keys and the active control', async ({ page }) => {
  const verify = await readNote(page, { mode: 'remote' });
  const input = body(page);
  await title(page).press('F8');
  await input.locator('p').first().click();
  await input.press('Shift+F9');
  await input.press('Alt+F8');
  await input.dispatchEvent('keydown', { key: 'F9', repeat: true });
  await input.dispatchEvent('compositionstart');
  for (const key of ['F3', 'F8', 'F9']) await input.dispatchEvent('keydown', { key });
  await input.dispatchEvent('compositionend');
  await expect(writing(page)).not.toHaveClass(/note-selected/);
  await expect(findControls(page).query).toBeHidden();
  await input.press('Control+f');
  const { query, count } = findControls(page);
  await query.fill('河');
  await query.press('F9');
  await query.dispatchEvent('compositionstart');
  await query.dispatchEvent('keydown', { key: 'F3', isComposing: true });
  await query.dispatchEvent('compositionend');
  await expect(count).toHaveText('1 / 5');
  await query.press('Escape');
  await expect(writing(page)).not.toHaveClass(/note-selected/);
  verify();
});
