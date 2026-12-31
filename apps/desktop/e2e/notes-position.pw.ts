import { expect, test, type Locator } from '@playwright/test';
import { body, capture, frame, switchMode, title } from './notes-support';
import { chapters, list, outline, preview, readNote, rich, source, stats } from './notes-reading-support';

const paragraph = '同一句话，**插入点**就在这里。';
const sample = [
  '# 旅行日志', '', paragraph, '', '~~~md', '## 重复标题', '~~~', '',
  '## 重复标题', '', chapters(8), '## 重复标题', '', paragraph, '',
  '散步结束', '========', '', '沿岸的小店已经开门。',
].join('\n');
const selection = (input: Locator) => input.evaluate(() => {
  const current = getSelection()!;
  const range = current.getRangeAt(0);
  return { text: current.toString(), backward: current.focusNode === range.startContainer &&
    current.focusOffset === range.startOffset };
});

for (const mode of ['ir', 'wysiwyg'] as const) {
  test(mode + ' maps backwards selections and the caret to the correct duplicate paragraph', async ({ page }) => {
    const verify = await readNote(page, { mode: 'local', markdown: sample });
    const input = mode === 'ir' ? body(page) : rich(page);
    if (mode !== 'ir') await switchMode(page, mode);
    const word = input.locator('strong').last();
    await word.click();
    await word.evaluate(el => getSelection()!.setBaseAndExtent(
      el.lastChild!, el.lastChild!.textContent!.length, el.firstChild!, 0));
    await expect.poll(() => selection(input)).toEqual({ text: '插入点', backward: true });
    await page.keyboard.press('Control+Alt+Digit9');
    const markdown = await source(page).inputValue();
    const index = markdown.lastIndexOf('插入点');
    const offsets = () => source(page).evaluate((el: HTMLTextAreaElement) =>
      [el.selectionStart, el.selectionEnd, el.selectionDirection]);
    await expect.poll(offsets).toEqual([index, index + 3, 'backward']);
    await expect(stats(page).locator('bdi')).toHaveText(/^3 \/ /);
    await page.keyboard.press('Control+Alt+' + (mode === 'ir' ? 'Digit8' : 'Digit7'));
    await expect.poll(() => selection(input)).toEqual({ text: '插入点', backward: true });
    await expect(word).toBeInViewport();
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowLeft');
    await switchMode(page, 'sv');
    expect((await offsets()).slice(0, 2)).toEqual([index + 2, index + 2]);
    await switchMode(page, mode);
    verify();
    await page.keyboard.insertText('位');
    await expect(input.locator('strong').last()).toHaveText('插入位点');
    await expect(input.locator('strong').first()).toHaveText('插入点');
    await switchMode(page, 'sv');
    await expect(source(page)).toHaveValue(markdown.slice(0, index + 2) + '位' + markdown.slice(index + 2));
  });
}

for (const mode of ['ir', 'wysiwyg'] as const) {
  test(mode + ' keeps typing outside a fenced block when the caret is before or after it', async ({ page }) => {
    const markdown = ['```js', 'let x = 42;', '```', ''].join('\n');
    const verify = await readNote(page, { mode: 'local', markdown });
    const input = mode === 'ir' ? body(page) : rich(page);
    const field = source(page);
    await switchMode(page, 'sv');
    await field.press('Control+End');
    await switchMode(page, mode);
    await expect(input.locator('.vditor-' + mode + '__preview')).toBeVisible();
    await switchMode(page, 'sv');
    await expect(field).toHaveValue(markdown);
    await expect(field).toHaveJSProperty('selectionStart', markdown.length);
    verify();
    for (const [offset, expected] of [
      [0, '中文\n\n' + markdown],
      [markdown.length, markdown + '\n中文\n'],
      [markdown.indexOf('x'), markdown.replace('x', '中文x')],
    ] as const) {
      await field.fill(markdown);
      await field.evaluate((el: HTMLTextAreaElement, at) => el.setSelectionRange(at, at), offset);
      await switchMode(page, mode);
      await expect(input).toBeFocused();
      await page.keyboard.insertText('中文');
      await switchMode(page, 'sv');
      await expect(field).toHaveValue(expected);
    }
  });
}

const destinations = [
  '[地图](https://example.org/正文)', '', '正文', '', '正文', '',
  '![旧城](https://example.org/旧城)', '', '旧城', '',
  '[阅读][参考]**参考**', '', '```js', 'js', '```', '', 'js', '',
  '[路线](https://example.org/walk_(walk) "walk")**walk**', '', '下一段', '',
  '[参考]: https://example.org/', '',
].join('\n');

for (const mode of ['ir', 'wysiwyg'] as const) {
  test(mode + ' skips addresses, image labels, references and fence info when switching at duplicate words',
    async ({ page }) => {
      const verify = await readNote(page, { mode: 'web', markdown: destinations });
      if (mode === 'wysiwyg') await switchMode(page, mode);
      const input = mode === 'ir' ? body(page) : rich(page);
      const field = source(page);
      const paragraph = (word: string) => input.locator('p').filter({ hasText: new RegExp('^' + word + '$') }).last();
      async function roundTrip(target: Locator, word: string, bold = false) {
        await target.click();
        await page.keyboard.press('End');
        await page.keyboard.press('Control+Slash');
        const markdown = await field.inputValue();
        const index = bold ? markdown.indexOf('**' + word + '**') + 2 : markdown.lastIndexOf(word);
        expect(index).toBeGreaterThan(0);
        const offset = index + word.length + (bold && mode === 'ir' ? 2 : 0);
        await expect(field).toHaveJSProperty('selectionStart', offset);
        await expect(field).toHaveJSProperty('selectionEnd', offset);
        await page.keyboard.press('Control+Alt+' + (mode === 'ir' ? 'Digit8' : 'Digit7'));
        await expect(input).toBeFocused();
        return markdown.slice(0, offset) + '新' + markdown.slice(offset);
      }
      for (const word of ['正文', '旧城', 'js']) await roundTrip(paragraph(word), word);
      await roundTrip(input.locator('strong').first(), '参考', true);
      const expected = await roundTrip(input.locator('strong').last(), 'walk', true);
      verify();
      await page.keyboard.insertText('新');
      await expect(input).toContainText('新');
      await page.keyboard.press('Control+z');
      await expect(input).not.toContainText('新');
      await page.keyboard.press('Control+y');
      await expect(input).toContainText('新');
      await page.keyboard.press('Control+Slash');
      await expect(field).toHaveValue(expected);
    });
}

test('the outline tracks the viewport and caret, skips fences, and jumps to duplicate and Setext headings',
  async ({ page }) => {
    const verify = await readNote(page, { mode: 'web', markdown: sample });
    await outline(page).click();
    const items = list(page).getByRole('button');
    await expect(items).toHaveCount(12);
    await expect(items.filter({ hasText: '重复标题' })).toHaveCount(2);
    await items.last().click();
    await expect(body(page).locator('h1').last()).toBeInViewport();
    await expect(items.last()).toHaveAttribute('aria-current', 'location');
    await body(page).hover();
    await page.mouse.wheel(0, -5000);
    await expect(items.first()).toHaveAttribute('aria-current', 'location');
    await items.first().focus();
    await page.keyboard.press('End');
    await expect(items.last()).toBeFocused();
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('Enter');
    await expect(outline(page).locator('bdi')).toHaveText('重复标题');
    await outline(page).click();
    await switchMode(page, 'sv');
    const input = source(page);
    const markdown = await input.inputValue();
    const line = markdown.lastIndexOf('重复标题');
    await expect(input).toHaveJSProperty('selectionStart', line + '重复标题'.length);
    await expect(preview(page).locator('h2').last()).toBeInViewport();
    await outline(page).click();
    await items.filter({ hasText: '重复标题' }).last().click();
    await expect(input).toHaveJSProperty('selectionStart', line);
    await expect(preview(page).locator('h2').last()).toBeInViewport();
    await outline(page).click();
    await items.last().click();
    await expect(input).toHaveJSProperty('selectionStart', markdown.indexOf('散步结束'));
    await expect(preview(page).locator('h1').last()).toBeInViewport();
    verify();
  });

test('empty outlines, heading changes and undo never copy markup into the navigation', async ({ page }) => {
  const markdown = '先写一段。\n';
  await readNote(page, { mode: 'local', markdown });
  await outline(page).click();
  await expect(list(page)).toContainText('添加标题后');
  await capture(page, 'reading-empty-outline', true);
  await switchMode(page, 'sv');
  await source(page).fill('# **城市**与 [山林](https://example.org)\n\n# 记录\n');
  await expect(preview(page).locator('h1')).toHaveCount(2);
  await switchMode(page, 'ir');
  await expect(list(page).locator('bdi')).toHaveText(['城市与 山林', '记录']);
  await expect(list(page).locator('a, strong, img')).toHaveCount(0);
  await body(page).locator('h1').last().click();
  await page.keyboard.press('End');
  await page.keyboard.insertText('手记');
  await expect(list(page).locator('bdi').last()).toHaveText('记录手记');
  await expect(frame(page).locator('.vditor-toolbar [data-type=undo]')).not.toHaveClass(/disabled/);
  await page.keyboard.press('Control+z');
  await expect(list(page).locator('bdi').last()).toHaveText('记录');
  await title(page).focus();
});

test('the mode shortcut keeps the caret and source navigation follows the current heading', async ({ page }) => {
  const markdown = '# 沿河漫步\n\n出发\n\n## 途中\n\n歇脚\n\n## 归来\n\n最后一站\n';
  const verify = await readNote(page, { mode: 'local', markdown });
  await body(page).locator('p').nth(1).click();
  await page.keyboard.press('End');
  await page.keyboard.press('Control+Slash');
  const field = source(page);
  await expect(field).toHaveJSProperty('selectionStart', markdown.indexOf('歇脚') + 2);
  await expect(preview(page).locator('h2')).toHaveCount(2);
  await field.press('Control+End');
  await expect(outline(page).locator('bdi')).toHaveText('归来');
  await field.press('Control+Home');
  await expect(outline(page).locator('bdi')).toHaveText('沿河漫步');
  await field.press('Control+Slash');
  await expect(rich(page)).toBeFocused();
  await expect.poll(() => rich(page).evaluate(el => el.querySelector('h1')!.contains(getSelection()!.focusNode)))
    .toBe(true);
  verify();
});

for (const width of [1100, 1660]) {
  test('split outline at ' + width + ' accepts keyboard navigation before the preview catches up', async ({ page }) => {
    const verify = await readNote(page, { mode: 'local', width, markdown: chapters(12) });
    await switchMode(page, 'sv');
    const field = source(page);
    const trigger = outline(page);
    const rows = list(page).getByRole('button');
    // Open immediately. Waiting for a preview heading here would miss the race with a deferred render.
    await trigger.press('Enter');
    await expect(rows).toHaveCount(12);
    await expect(list(page).locator('button:focus')).toHaveCount(1);
    await page.keyboard.press('End');
    await expect(rows.last()).toBeFocused();
    await capture(page, 'outline-keyboard-' + width, true);
    await page.keyboard.press('Enter');
    await expect(field).toBeFocused();
    await expect(field).toHaveJSProperty('selectionStart', (await field.inputValue()).indexOf('第 12 站'));
    verify();
    if (width === 1660) await trigger.click();
    await field.fill('# 出发\n\n## 回来\n');
    await trigger.press('Enter');
    await expect(rows.locator('bdi')).toHaveText(['出发', '回来']);
    await page.keyboard.press('Home');
    await expect(rows.first()).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(list(page)).toBeHidden();
  });
}

test('clearing the split pane removes stale headings and an update never steals focus back', async ({ page }) => {
  const markdown = '# 城市漫步\n\n## 返程\n';
  await readNote(page, { mode: 'web', width: 1660, markdown });
  await switchMode(page, 'sv');
  const trigger = outline(page);
  const field = source(page);
  await trigger.press('Enter');
  await expect(list(page).locator('bdi')).toHaveText(['城市漫步', '返程']);
  for (const blank of ['', '  \n\n']) {
    await field.fill(blank);
    await expect(list(page)).toContainText('添加标题后');
    await expect(trigger.locator('bdi')).toHaveText('');
    await trigger.click();
    await field.fill(markdown);
    await trigger.evaluate(button => {
      if (!(button instanceof HTMLButtonElement)) throw new Error('Expected the outline button');
      button.focus();
      button.click();
      document.querySelector<HTMLTextAreaElement>('textarea.vditor-sv')!.focus();
    });
    await expect(list(page).locator('bdi')).toHaveText(['城市漫步', '返程']);
    await expect(field).toBeFocused();
  }
});
