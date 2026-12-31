import { devices, expect, test, webkit, type Locator, type Page } from '@playwright/test';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';
import { body, capture, frame, switchMode, title, visit, type Mode } from './notes-support';
import { preview, readNote, rich, source } from './notes-reading-support';

test.use({ hasTouch: true, launchOptions: testBrowserLaunchOptions({
  args: ['--blink-settings=caretBrowsingEnabled=true'], ignoreDefaultArgs: ['--hide-scrollbars'],
}) });

function controls(page: Page) {
  const editor = frame(page);
  const panel = editor.getByRole('dialog', { name: '查找' });
  const button = (name: string) => panel.getByRole('button', { name });
  return {
    panel, query: panel.getByRole('searchbox'), count: panel.locator('output'),
    trigger: editor.getByRole('button', { name: '查找', exact: true }),
    next: button('下一个'), previous: button('上一个'), exact: button('区分大小写'), close: button('关闭'),
  };
}

async function checkRich(page: Page, phone: boolean, label: string) {
  const { query, panel, count, next, previous, exact, trigger } = controls(page);
  await body(page).locator('strong').first().evaluate(node => {
    const text = node.firstChild!;
    getSelection()!.setBaseAndExtent(text, 0, text, 4);
  });
  if (phone) await trigger.tap();
  else await page.keyboard.press('Control+f');
  await expect(query).toBeFocused();
  await expect(query).toHaveValue('带上相机');
  await expect(query).not.toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
  await expect(next).toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
  await query.fill('走，带上相机，');
  await expect(count).toHaveText('1 / 1');
  await query.fill('河');
  await expect(count).toHaveText('1 / 5');
  await capture(page, label + '-matches', true);
  if (phone) await previous.tap();
  else await query.press('Shift+Enter');
  await expect(count).toHaveText('5 / 5');
  await expect(body(page).locator('p').last()).toBeInViewport();
  await capture(page, label + '-last', true);
  await query.press('Enter');
  await expect(count).toHaveText('1 / 5');
  await query.fill('STOPS');
  await expect(count).toHaveText('1 / 2');
  await exact.click();
  await expect(count).toHaveText('0 / 0');
  await expect(next).toBeDisabled();
  await expect(previous).toBeDisabled();
  await capture(page, label + '-none', true);
  await exact.click();
  await query.fill('河畔书店');
  await expect(count).toHaveText('1 / 2');
  await query.press('Escape');
  await expect(panel).toBeHidden();
  if (!phone) {
    await expect(body(page)).toBeFocused();
    expect(await body(page).evaluate(() => getSelection()?.toString())).toBe('河畔书店');
  }
}

async function checkModes(page: Page, phone: boolean, label: string) {
  const { trigger, query, count, next, close } = controls(page);
  await switchMode(page, 'wysiwyg', phone);
  if (phone) await trigger.tap();
  else await rich(page).press('Meta+f');
  await query.fill('按 F 可以');
  await expect(count).toHaveText('1 / 1');
  await query.fill('河畔书店');
  await expect(count).toHaveText('1 / 2');
  await next.click();
  await expect(count).toHaveText('2 / 2');
  await capture(page, label + '-code', true);
  await close.click();
  await switchMode(page, 'sv', phone);
  const text = await source(page).inputValue();
  if (phone) await trigger.tap();
  else await title(page).press('Control+f');
  await query.fill('**');
  await expect(count).toHaveText('1 / 4');
  await query.fill('沿河');
  await expect(count).toHaveText('1 / 1');
  await expect(frame(page).locator('.note-find-highlight span').first()).toBeInViewport();
  await expect(preview(page).locator('p').last()).toBeInViewport();
  await capture(page, label + '-source', true);
  await close.click();
  await expect(source(page)).toHaveValue(text);
  if (!phone) {
    await expect(source(page)).toBeFocused();
    await expect(source(page)).toHaveJSProperty('selectionStart', text.indexOf('沿河'));
    await expect(source(page)).toHaveJSProperty('selectionEnd', text.indexOf('沿河') + 2);
  }
}

async function checkFind(page: Page, mode: Mode, label: string) {
  const phone = mode === 'phone';
  const dark = mode === 'remote' || phone;
  const verify = await readNote(page, { mode, dark, size: dark ? 18 : 14, width: mode === 'remote' ? 994 : undefined });
  await checkRich(page, phone, label);
  await checkModes(page, phone, label);
  await source(page).press('Control+s');
  await expect(page.locator('.notes-status')).toContainText('本机副本');
  verify();
}

for (const mode of ['local', 'remote', 'web', 'phone'] as const) {
  test(mode + ' finds selections, wraps and searches all three modes without edits', async ({ page }) => {
    await checkFind(page, mode, 'find-' + mode);
  });
}

if (process.env.NOTES_WEBKIT) test('iPhone WebKit finds matches by touch', async () => {
  const browser = await webkit.launch();
  try {
    const page = await browser.newPage({ ...devices['iPhone 13'], locale: 'zh-CN', deviceScaleFactor: 1 });
    await checkFind(page, 'phone', 'find-webkit');
  } finally { await browser.close(); }
});

test('a heading selection searches the words without the Markdown prefix', async ({ page }) => {
  const verify = await readNote(page, { mode: 'local' });
  const heading = body(page).locator('h1');
  await heading.click();
  await heading.evaluate(el => {
    const title = el.lastChild!;
    getSelection()!.setBaseAndExtent(title, 0, title, title.textContent!.length);
  });
  await page.keyboard.press('Control+f');
  const { query, count } = controls(page);
  await expect(query).toHaveValue('城市漫步手记');
  await expect(count).toHaveText('1 / 1');
  await capture(page, 'find-local-title', true);
  await query.press('Escape');
  expect(await heading.evaluate(() => getSelection()?.toString())).toBe('城市漫步手记');
  verify();
});

test('custom bindings take priority and an IME confirmation does not advance a match', async ({ page }) => {
  const verify = await readNote(page, { mode: 'local' });
  const editor = frame(page);
  await editor.locator('[data-type=edit-mode]').click();
  await editor.getByRole('button', { name: '自定义快捷键' }).click();
  const settings = editor.getByRole('dialog', { name: '自定义快捷键' });
  await settings.locator('[data-action=toggle]').press('Control+f');
  await settings.getByRole('button', { name: '保存', exact: true }).click();
  await body(page).press('Control+f');
  await expect(source(page)).toBeVisible();
  const { trigger, query, count, panel } = controls(page);
  await expect(panel).toBeHidden();
  await trigger.click();
  await query.fill('河');
  await expect(count).toHaveText('1 / 5');
  await query.dispatchEvent('compositionstart');
  await query.dispatchEvent('keydown', { key: 'Enter', isComposing: true });
  await query.dispatchEvent('compositionend');
  await expect(count).toHaveText('1 / 5');
  await query.press('Enter');
  await expect(count).toHaveText('2 / 5');
  await query.fill('');
  await expect(count).toBeEmpty();
  await query.press('Escape');
  await title(page).press('Control+f');
  await expect(rich(page)).toBeVisible();
  verify();
});

test('a long note on a 320px phone keeps the query usable and wraps to the last match', async ({ page }) => {
  const markdown = '河'.repeat(12345) + '😀';
  const verify = await readNote(page, { mode: 'phone', width: 320, size: 24, markdown });
  const { panel, trigger, previous, count, query, close } = controls(page);
  await trigger.tap();
  await query.fill('河');
  await expect(count).toHaveText('1 / 12345');
  await previous.tap();
  await expect(count).toHaveText('12345 / 12345');
  await expect.poll(() => body(page).evaluate(el => el.scrollTop)).toBeGreaterThan(1000);
  await capture(page, 'find-phone-large', true);
  expect(await panel.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  expect((await query.boundingBox())!.width).toBeGreaterThanOrEqual(64);
  await query.fill('😀');
  await expect(count).toHaveText('1 / 1');
  await close.tap();
  verify();
});

test('finding a selected duplicate returns to the same text and leaves undo for the real edit', async ({ page }) => {
  const markdown = '第一处 书店\n\n第二处 书店\n';
  const verify = await readNote(page, { mode: 'local', markdown });
  const { query, count } = controls(page);
  const paragraph = body(page).locator('p').last();
  await paragraph.click();
  await paragraph.evaluate(el => getSelection()!.setBaseAndExtent(el.firstChild!, 6, el.firstChild!, 4));
  await page.keyboard.press('Control+f');
  await expect(query).toHaveValue('书店');
  await expect(count).toHaveText('2 / 2');
  await query.press('Escape');
  await expect(body(page)).toBeFocused();
  verify();
  await page.keyboard.insertText('书房');
  await expect(paragraph).toHaveText('第二处 书房');
  await expect(body(page).locator('p').first()).toHaveText('第一处 书店');
  await page.keyboard.press('Control+z');
  await expect(paragraph).toHaveText('第二处 书店');
  await switchMode(page, 'sv');
  await source(page).evaluate((el: HTMLTextAreaElement) => {
    const index = el.value.lastIndexOf('书店');
    el.setSelectionRange(index, index + 2);
  });
  await source(page).press('Control+f');
  await expect(count).toHaveText('2 / 2');
  await query.press('Escape');
  await expect(source(page)).toHaveJSProperty('selectionStart', markdown.lastIndexOf('书店'));
});

test('a long literal selection and Unicode case changes preserve the source offsets', async ({ page }) => {
  const term = 'Xa'.repeat(45_000);
  const markdown = 'İ 👋 ΟΣ ' + term + ' τέλος (.*)? 👋 ΟΣ\n';
  const verify = await readNote(page, { mode: 'web', markdown });
  await switchMode(page, 'sv');
  const field = source(page);
  await field.evaluate((el: HTMLTextAreaElement, word) => {
    const start = el.value.indexOf(word);
    el.setSelectionRange(start, start + word.length);
  }, term);
  await field.press('Control+f');
  const { count, exact, query } = controls(page);
  await expect(count).toHaveText('1 / 1');
  expect(await query.inputValue()).toBe(term);
  const overlay = frame(page).locator('.note-find-highlight span');
  await expect(overlay.first()).toBeInViewport();
  expect(await overlay.count()).toBeLessThan(100);
  await query.fill('(.*)?');
  await expect(count).toHaveText('1 / 1');
  await query.fill('👋 οσ');
  await expect(count).toHaveText('1 / 2');
  await exact.click();
  await expect(count).toHaveText('0 / 0');
  await exact.click();
  await query.press('Enter');
  await expect(count).toHaveText('2 / 2');
  await query.press('Escape');
  await expect(field).toHaveJSProperty('selectionStart', markdown.lastIndexOf('👋'));
  await expect(field).toHaveValue(markdown);
  verify();
});

test('a shrinking phone viewport leaves context around a match above the keyboard', async ({ page }) => {
  const markdown = ['沿着河岸。\n\n'.repeat(15), '停在书店旁。', '\n\n接着走。'.repeat(20)].join('');
  const verify = await readNote(page, { mode: 'phone', size: 18, dark: true, markdown });
  const { query, trigger, count } = controls(page);
  await trigger.tap();
  await query.fill('书店');
  await expect(count).toHaveText('1 / 1');
  const remaining = () => body(page).evaluate(input => {
    const match = CSS.highlights.get('note-match')?.values().next().value;
    if (!(match instanceof Range)) throw Error('No active search result');
    const box = input.getBoundingClientRect();
    const line = match.getBoundingClientRect();
    return { above: line.top - box.top, below: box.bottom - line.bottom, height: box.height };
  });
  const size = page.viewportSize()!;
  const before = await remaining();
  expect(before.below).toBeGreaterThan(60);
  await page.setViewportSize({ width: size.width, height: size.height - Math.floor(before.below) + 2 });
  await expect.poll(async () => (await remaining()).height).toBeLessThan(before.height - 50);
  await expect.poll(async () => (await remaining()).below).toBeGreaterThan(12);
  expect((await remaining()).above).toBeGreaterThan(12);
  await capture(page, 'find-phone-keyboard', true);
  await page.setViewportSize(size);
  await expect.poll(async () => (await remaining()).height).toBeCloseTo(before.height, 0);
  await expect(count).toHaveText('1 / 1');
  await expect(query).toBeFocused();
  verify();
});

async function scrollCodeToEnd(page: Page, code: Locator, phone: boolean) {
  const remaining = () => code.evaluate(el => el.scrollWidth - el.clientWidth - el.scrollLeft);
  expect(await remaining()).toBeGreaterThan(0);
  if (!phone) {
    await code.hover();
    await page.mouse.wheel((await remaining()) + 100, 0);
  } else {
    const box = (await code.boundingBox())!;
    const session = await page.context().newCDPSession(page);
    const point = (p: number) => [{ x: box.x + box.width * p, y: box.y + box.height / 2 }];
    try {
      for (let i = 0; i < 5 && await remaining() > 1; i++) {
        await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: point(.88) });
        for (const p of [.7, .55, .4, .25, .12]) {
          await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: point(p) });
        }
        await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      }
    } finally { await session.detach(); }
  }
  await expect.poll(remaining).toBeLessThanOrEqual(1);
}

for (const mode of ['local', 'remote', 'web', 'phone'] as const) {
  for (const dark of [false, true]) for (const size of [14, 18]) {
    const name = 'code-' + mode + (dark ? '-dark-' : '-light-') + size;
    test(name + ' fits short code and scrolls a wide line to its last character', async ({ page }) => {
      const phone = mode === 'phone';
      const long = 'const stop = "' + 'riverside/'.repeat(phone ? 7 : 22) + 'station"';
      const markdown = ['```js', 'let x = 1', '```', '', '```js', long, '```', ''].join('\n');
      const verify = await readNote(page, { mode, size, dark, markdown });
      const blocks = body(page).locator('.vditor-ir__preview code');
      await expect(blocks).toHaveCount(2);
      expect(await blocks.first().evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
      const code = blocks.last();
      const height = () => code.evaluate(el => getComputedStyle(el, '::-webkit-scrollbar').height);
      await expect.poll(height).toBe('8px');
      await scrollCodeToEnd(page, code, phone);
      await expect(code).toHaveText(long);
      const button = body(page).getByRole('button', { name: '复制代码' }).last();
      await expect(button).toBeInViewport();
      const box = (await code.boundingBox())!;
      expect((await button.boundingBox())!.x).toBeGreaterThanOrEqual(box.x + box.width - 1);
      await capture(page, name, true);
      verify();
    });
  }
}

test('a search hit in a wide code block is visible without editing the code', async ({ page }) => {
  const markdown = ['```js', 'const example = "' + 'name'.repeat(52) + 'river"', '```'].join('\n');
  const verify = await readNote(page, { mode: 'phone', markdown });
  const { trigger, query, count } = controls(page);
  await trigger.tap();
  await query.fill('river');
  await expect(count).toHaveText('1 / 1');
  const code = body(page).locator('.vditor-ir__preview code');
  await expect.poll(() => code.evaluate(el => {
    const name = el.querySelector('.hljs-string')!;
    return name.getBoundingClientRect().right <= el.getBoundingClientRect().right + 1;
  })).toBe(true);
  await capture(page, 'find-phone-wide-code', true);
  verify();
});

for (const mode of ['ir', 'wysiwyg'] as const) {
  test(mode + ' resumes editing at the selected code match after closing find', async ({ page }) => {
    const markdown = ['# 代码', '', '```js', 'const note = "river"', 'console.log(note)', '```', ''].join('\n');
    const verify = await readNote(page, { mode: 'local', markdown });
    if (mode === 'wysiwyg') await switchMode(page, mode);
    const { query, count, trigger } = controls(page);
    await trigger.click();
    await query.fill('note');
    await expect(count).toHaveText('1 / 2');
    await query.press('Enter');
    await expect(count).toHaveText('2 / 2');
    await query.press('Escape');
    const input = mode === 'ir' ? body(page) : rich(page);
    await expect(input).toBeFocused();
    expect(await input.evaluate(() => getSelection()?.toString())).toBe('note');
    verify();
    await page.keyboard.insertText('value');
    const editable = input.locator('pre:is(.vditor-ir__marker--pre, .vditor-wysiwyg__pre) code');
    await expect(editable).toContainText('log(value)');
    await page.keyboard.press('Control+z');
    await expect(editable).toContainText('log(note)');
    await page.keyboard.press('Control+y');
    await expect(editable).toContainText('log(value)');
    await switchMode(page, 'sv');
    await expect(source(page)).toHaveValue(markdown.replace('log(note)', 'log(value)'));
    await source(page).press('Control+s');
    await expect(page.locator('.notes-status')).toContainText('本机副本');
    await visit(page, 'local');
    await expect(source(page)).toHaveValue(markdown.replace('log(note)', 'log(value)'));
  });
}
