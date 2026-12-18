import { devices, expect, test, webkit, type Locator, type Page } from '@playwright/test';
import { body, capture, Directory, frame, startNotes, switchMode, title, visit, type Mode } from './notes-support';

const source = (page: Page) => frame(page).locator('.vditor-sv');
const code = (page: Page) => body(page).locator('.vditor-ir__marker--pre > code');
const preview = (page: Page) => body(page).locator('.vditor-ir__preview');
const sample = 'if (a > 0) {\n\trun(a);\n}\n';
const fence = '```javascript\n' + sample + '```\n';

async function setup(page: Page, mode: Mode, dark = mode === 'remote' || mode === 'phone') {
  if (mode === 'phone') await page.setViewportSize({ width: 393, height: 810 });
  if (mode === 'remote') await page.setViewportSize({ width: 994, height: 732 });
  await startNotes(page, { mode, dark, size: dark ? 18 : 14, cloud: new Directory() });
  await visit(page, mode);
  await page.locator('.notes-add').click();
  await title(page).fill('代码缩进');
  await body(page).click();
}

async function typeCode(page: Page, label: string) {
  await expect(body(page)).toHaveAttribute('autocorrect', 'off');
  await expect(body(page)).toHaveAttribute('autocapitalize', 'off');
  await page.keyboard.type('```java');
  await page.keyboard.press('ArrowDown');
  await expect(frame(page).locator('.vditor-hint [aria-current=true]')).toHaveText('javascript');
  await page.keyboard.press('Enter');
  await page.keyboard.type('if (a > 0) {');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  await expect(body(page)).toBeFocused();
  await page.keyboard.type('run(a);');
  await page.keyboard.press('Enter');
  await page.keyboard.type('}');
  await expect(code(page)).toBeVisible();
  await expect(code(page)).toHaveCSS('tab-size', '4');
  await expect.poll(() => code(page).textContent()).toBe(sample);
  await expect(preview(page)).toBeHidden();
  await capture(page, 'input-' + label + '-editing', true);
}

for (const mode of ['local', 'remote', 'web', 'phone'] as const) {
  test(mode + ' keeps a single code block while typing and saves a literal Tab', async ({ page }) => {
    await setup(page, mode);
    await typeCode(page, mode);
    await switchMode(page, 'sv');
    await expect(source(page)).toHaveValue(fence);
    await source(page).fill(fence + '\n下一段\n');
    await expect(frame(page).locator('.vditor-preview code')).toBeVisible();
    await capture(page, 'input-' + mode + '-split');
    await switchMode(page, 'ir');
    await body(page).getByText('下一段').click();
    await expect(preview(page)).toBeVisible();
    await expect(body(page).locator('.vditor-ir__marker--pre')).toBeHidden();
    await capture(page, 'input-' + mode + '-rendered');
    await switchMode(page, 'wysiwyg');
    const rich = frame(page).locator('.vditor-wysiwyg');
    await rich.locator('.vditor-wysiwyg__preview').click();
    await expect(rich.locator('.vditor-wysiwyg__pre')).toBeVisible();
    await expect(rich.locator('.vditor-wysiwyg__preview')).toBeHidden();
    await capture(page, 'input-' + mode + '-rich', true);
    await rich.getByText('下一段').click();
    await expect(rich.locator('.vditor-wysiwyg__preview')).toBeVisible();
  });
}

async function selectContents(target: Locator) {
  await target.evaluate(el => {
    const range = document.createRange();
    range.selectNodeContents(el);
    const selection = getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
  });
}

for (const mode of ['ir', 'wysiwyg', 'sv'] as const) {
  test(mode + ' indents and outdents selected lines without deleting them', async ({ page }) => {
    await setup(page, 'web');
    await switchMode(page, 'sv');
    await source(page).fill(fence);
    const rich = frame(page).locator('.vditor-wysiwyg');
    const target = mode === 'ir' ? code(page) : rich.locator('.vditor-wysiwyg__pre > code');
    if (mode === 'sv') {
      await source(page).evaluate((el: HTMLTextAreaElement, text) => {
        const start = el.value.indexOf(text);
        el.setSelectionRange(start, start + text.length, 'backward');
      }, sample);
    } else {
      await switchMode(page, mode);
      await (mode === 'ir' ? preview(page) : rich.locator('.vditor-wysiwyg__preview')).click();
      await selectContents(target);
    }
    const changed = '\tif (a > 0) {\n\t\trun(a);\n\t}\n';
    const check = async (text: string) => {
      if (mode === 'sv') await expect(source(page)).toHaveValue(fence.replace(sample, text));
      else await expect.poll(() => target.textContent()).toBe(text);
    };
    await page.keyboard.press('Tab');
    await check(changed);
    await page.keyboard.press('Shift+Tab');
    await check(sample);
    await page.keyboard.press('Control+z');
    await check(changed);
    await page.keyboard.press('Control+y');
    await check(sample);
    if (mode !== 'sv') await switchMode(page, 'sv');
    await expect(source(page)).toHaveValue(fence);
  });
}

test('Tab stays inside text, ignores IME and browser shortcuts and preserves table navigation', async ({ page }) => {
  await setup(page, 'local');
  await page.keyboard.type('left');
  await page.keyboard.press('Tab');
  await page.keyboard.type('right');
  const paragraph = body(page).locator('p');
  await expect.poll(() => paragraph.textContent()).toBe('left\tright');
  const ignored = [{ isComposing: true }, { keyCode: 229 }, { ctrlKey: true }, { altKey: true }, { metaKey: true }];
  for (const flags of ignored) {
    await body(page).dispatchEvent('keydown', { key: 'Tab', ...flags });
  }
  await expect(body(page)).toBeFocused();
  await expect.poll(() => paragraph.textContent()).toBe('left\tright');
  await switchMode(page, 'sv');
  await source(page).fill('left');
  await page.keyboard.press('Tab');
  await page.keyboard.type('right');
  await expect(source(page)).toHaveValue('left\tright');
  await source(page).fill('| one | two |\n| --- | --- |\n| a | b |\n');
  await switchMode(page, 'ir');
  const header = body(page).locator('th');
  await header.first().click();
  await page.keyboard.press('Tab');
  await expect.poll(() => header.nth(1).evaluate(el => el.contains(getSelection()?.focusNode ?? null))).toBe(true);
  await page.keyboard.press('Shift+Tab');
  await expect.poll(() => header.first().evaluate(el => el.contains(getSelection()?.focusNode ?? null))).toBe(true);
});

test('single-line outdent removes one level and skips unselected lines', async ({ page }) => {
  await setup(page, 'web');
  await switchMode(page, 'sv');
  const input = source(page);
  await input.fill('first\n    a\n\tb\nend');
  await input.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(6, el.value.indexOf('end')));
  await page.keyboard.press('Shift+Tab');
  await expect(input).toHaveValue('first\na\nb\nend');
  await page.keyboard.press('Tab');
  await expect(input).toHaveValue('first\n\ta\n\tb\nend');
  await input.fill('');
  await switchMode(page, 'ir');
  await body(page).click();
  await page.keyboard.type('```js');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await page.keyboard.type('42');
  await expect.poll(() => code(page).textContent()).toBe('\t\t42\n');
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.type('0');
  await expect.poll(() => code(page).textContent()).toBe('\t420\n');
  await switchMode(page, 'sv');
  await expect(input).toHaveValue('```js\n\t420\n```\n');
});

for (const mode of ['ir', 'wysiwyg'] as const) {
  test(mode + ' keeps a paragraph at line start and refreshes code when Tab is the last edit', async ({ page }) => {
    await setup(page, 'web');
    const rich = frame(page).locator('.vditor-wysiwyg [contenteditable=true]').first();
    const input = mode === 'ir' ? body(page) : rich;
    if (mode === 'wysiwyg') {
      await switchMode(page, mode);
      await input.click();
    }
    await page.keyboard.press('Tab');
    await page.keyboard.type('first');
    await expect(input.locator('p')).toHaveText('first');
    await switchMode(page, 'sv');
    await expect(source(page)).toHaveValue('\u2002'.repeat(4) + 'first\n');
    await switchMode(page, mode);
    await input.locator('p').click();
    await page.keyboard.press('Shift+Tab');
    await switchMode(page, 'sv');
    await expect(source(page)).toHaveValue('first\n');
    await source(page).fill(fence + '\nend\n');
    await switchMode(page, mode);
    const result = input.locator('.vditor-' + mode + '__preview');
    await result.click();
    await page.keyboard.press('Home');
    await page.keyboard.press('Tab');
    await input.getByText('end').click();
    await expect(result).toBeVisible();
    await expect.poll(() => result.locator('code').textContent()).toBe('\t' + sample);
  });
}

test('selected paragraphs keep their formatting and list indentation still nests items', async ({ page }) => {
  await setup(page, 'web');
  await switchMode(page, 'sv');
  await source(page).fill('first **bold**\n\nsecond\n');
  await switchMode(page, 'ir');
  await body(page).locator('p').first().click();
  await selectContents(body(page));
  await page.keyboard.press('Tab');
  const texts = () => body(page).locator('p').allTextContents();
  const indent = '\u2002'.repeat(4);
  await expect.poll(texts).toEqual([indent + 'first **bold**', indent + 'second']);
  await page.keyboard.press('Shift+Tab');
  await expect.poll(texts).toEqual(['first **bold**', 'second']);
  await expect(body(page).locator('strong')).toHaveText('bold');
  await switchMode(page, 'sv');
  await source(page).fill('- first\n- second\n');
  await switchMode(page, 'ir');
  await body(page).locator('li').nth(1).click();
  await page.keyboard.press('Home');
  await page.keyboard.press('Tab');
  await expect(body(page).locator('li li')).toHaveText('second');
  await page.keyboard.press('Shift+Tab');
  await expect(body(page).locator('li li')).toHaveCount(0);
});

if (process.env.NOTES_WEBKIT) test('iPhone WebKit keeps Tab in the active code block', async () => {
  const browser = await webkit.launch();
  try {
    const page = await browser.newPage({ ...devices['iPhone 13'], locale: 'zh-CN', deviceScaleFactor: 1 });
    await setup(page, 'phone', false);
    await typeCode(page, 'webkit');
  } finally { await browser.close(); }
});
