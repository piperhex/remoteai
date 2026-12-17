import { devices, expect, test, webkit, type Locator, type Page } from '@playwright/test';
import { body, capture, Directory, frame, startNotes, switchMode, title, visit } from './notes-support';

// An empty contenteditable reports an empty Range. Measure the caret before the first keystroke.
async function caretTop(page: Page, input: Locator) {
  const { x, y } = (await input.boundingBox())!;
  const inset = await input.evaluate(el => parseFloat(getComputedStyle(el).paddingLeft));
  const clip = { x: Math.round(x + inset) - 1, y, width: 3, height: 80 };
  const style = '[contenteditable] { caret-animation: manual; caret-color: magenta; }';
  const image = await page.screenshot({ clip, caret: 'initial', style, scale: 'css' });
  const top = await page.evaluate(async src => {
    const bitmap = new Image();
    bitmap.src = src;
    await bitmap.decode();
    const context = document.createElement('canvas').getContext('2d')!;
    context.drawImage(bitmap, 0, 0);
    const { data } = context.getImageData(0, 0, bitmap.width, bitmap.height);
    for (let i = 0; i < data.length; i += 4) {
      if (data[i] > 240 && data[i + 1] < 15 && data[i + 2] > 240) return Math.floor(i / 4 / bitmap.width);
    }
    return -1;
  }, 'data:image/png;base64,' + image.toString('base64'));
  expect(top).toBeGreaterThan(0);
  return top;
}

async function checkFirstLine(page: Page, input: Locator, label: string) {
  const hint = () => input.evaluate(el => getComputedStyle(el, '::before').content);
  await input.click({ position: { x: 45, y: 30 } });
  await expect(input).toBeFocused();
  const placeholder = JSON.stringify(await input.getAttribute('placeholder'));
  expect(await hint()).toBe(placeholder);
  await capture(page, label, true);
  const empty = await caretTop(page, input);
  await page.keyboard.insertText('写');
  await expect(input).toHaveText('写');
  expect(await hint()).toBe('none');
  const typed = await input.evaluate(el =>
    window.getSelection()!.getRangeAt(0).getBoundingClientRect().top - el.getBoundingClientRect().top);
  // The empty line and the text run can round fractional font metrics to adjacent device pixels.
  expect(Math.abs(Math.round(typed) - empty)).toBeLessThanOrEqual(1);
  await input.press('Backspace');
  await expect(input).toBeEmpty();
  expect(await hint()).toBe(placeholder);
  await title(page).focus();
  await input.click();
  expect(await caretTop(page, input)).toEqual(empty);
}

for (const mode of ['local', 'remote', 'web', 'phone'] as const) {
  for (const dark of [false, true]) test(mode + ' empty note ' + (dark ? 'dark' : 'light'), async ({ page }) => {
    const label = 'empty-' + mode + (dark ? '-dark-18' : '-light-14');
    const phone = mode === 'phone';
    await page.setViewportSize(phone ? { width: 393, height: 810 } : { width: dark ? 994 : 1320, height: 804 });
    await startNotes(page, { mode, cloud: new Directory(), dark, size: dark ? 18 : 14 });
    await visit(page, mode);
    await page.locator('.notes-add').click();
    await checkFirstLine(page, body(page), label + '-ir');
    await switchMode(page, 'wysiwyg');
    const rich = frame(page).locator('.vditor-wysiwyg [contenteditable=true]').first();
    await checkFirstLine(page, rich, label + '-wysiwyg');
    await switchMode(page, 'sv');
    const source = frame(page).locator('.vditor-sv');
    await expect(source).toHaveValue('');
    await expect(source).toHaveJSProperty('selectionStart', 0);
    await expect(frame(page).locator('.vditor-sv:placeholder-shown')).toBeVisible();
    await source.focus();
    await capture(page, label + '-sv', true);
    await source.press('Enter');
    await switchMode(page, 'ir');
    await switchMode(page, 'sv');
    await expect(source).toHaveValue('\n');
    await source.press('Control+a');
    await source.press('Backspace');
    await expect(source).toHaveValue('');
    await source.press('Control+s');
    await expect(page.locator('.notes-status')).toContainText('本机副本');
    await visit(page, mode);
    await expect(frame(page).locator('.vditor-sv:placeholder-shown')).toBeVisible();
  });
}

test('deleting all blocks restores the hint and keeps the source empty after switching views', async ({ page }) => {
  // Vditor coalesces edits for 90 ms. Treat mode changes, deletion and undo as separate user actions.
  await page.clock.install();
  const finishEdit = () => page.clock.fastForward(100);
  const storage = await startNotes(page, { mode: 'web', cloud: new Directory() });
  storage.offline = true;
  await visit(page, 'web');
  await page.locator('.notes-add').click();
  await expect(body(page)).toBeVisible();
  const source = frame(page).locator('.vditor-sv');
  for (const mode of ['ir', 'wysiwyg'] as const) {
    await switchMode(page, 'sv');
    await source.fill('# 旅行手记\n\n周六启程。\n\n- 背包\n- 阅读\n');
    await switchMode(page, mode);
    const input = frame(page).locator('.vditor-' + mode + ' [contenteditable=true]').first();
    await expect(input).toContainText('周六启程');
    await finishEdit();
    // Clicking below a list inserts an empty paragraph outside the selected blocks.
    await input.click();
    await input.press('Control+a');
    await input.press('Backspace');
    await expect.poll(() => input.evaluate(el => el.matches(':empty'))).toBe(true);
    await expect(input).toBeFocused();
    await finishEdit();
    await capture(page, 'erased-' + mode, true);
    await input.press('Control+z');
    await expect(input).toContainText('周六启程');
    await expect(input).toContainText('阅读');
    await frame(page).locator('.vditor-toolbar [data-type=redo]').click();
    await expect.poll(() => input.evaluate(el => el.matches(':empty'))).toBe(true);
    await page.keyboard.insertText('再次输入');
    await expect(input).toHaveText('再次输入');
    await input.press('Control+a');
    await input.press('Delete');
    await switchMode(page, 'sv');
    await expect(source).toHaveValue('');
    await switchMode(page, mode);
  }
  await visit(page, 'web');
  await expect(frame(page).locator('.vditor-wysiwyg [contenteditable=true]').first()).toBeEmpty();
});

if (process.env.NOTES_WEBKIT) test('iPhone WebKit restores the empty hint in rich and split modes', async () => {
  const browser = await webkit.launch();
  try {
    const page = await browser.newPage({ ...devices['iPhone 13'], locale: 'zh-CN', deviceScaleFactor: 1 });
    await startNotes(page, { mode: 'phone', cloud: new Directory() });
    await visit(page, 'phone');
    await page.locator('.notes-add').tap();
    await body(page).tap();
    await page.keyboard.insertText('写');
    await body(page).press('Backspace');
    await expect(body(page)).toBeEmpty();
    await capture(page, 'empty-webkit-ir', true);
    await switchMode(page, 'sv', true);
    const source = frame(page).locator('.vditor-sv:placeholder-shown');
    await expect(source).toBeVisible();
    await source.tap();
    await capture(page, 'empty-webkit-sv', true);
    await switchMode(page, 'wysiwyg', true);
    const rich = frame(page).locator('.vditor-wysiwyg [contenteditable=true]').first();
    await rich.tap();
    await expect(rich).toBeEmpty();
    await capture(page, 'empty-webkit-wysiwyg', true);
  } finally { await browser.close(); }
});
