import { devices, expect, test, webkit, type Locator, type Page, type Route } from '@playwright/test';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';
import { back, body, capture, create, Directory, frame, startNotes, switchMode, title, visit } from './notes-support';
import type { Mode } from './notes-support';
import { chapters, readNote, rich, source, walk } from './notes-reading-support';

test.use({ hasTouch: true, launchOptions: testBrowserLaunchOptions({
  args: ['--blink-settings=caretBrowsingEnabled=true'], ignoreDefaultArgs: ['--hide-scrollbars'],
}) });

async function prepare(page: Page, mode: Mode, markdown = walk) {
  const dark = mode === 'remote' || mode === 'phone';
  return readNote(page, { mode, dark, size: dark ? 18 : 14, markdown, width: mode === 'remote' ? 994 : undefined,
    desktopEvents: mode === 'local' || mode === 'remote' });
}

async function changeLanguage(page: Page, mode: Mode, language: string) {
  await page.evaluate(({ desktop, language }) => {
    if (desktop) {
      window.dispatchEvent(new CustomEvent('fixture-codex-switch:language-changed', { detail: language }));
      return;
    }
    const key = 'codex-switch.web.language.v1';
    localStorage.setItem(key, language);
    window.dispatchEvent(new StorageEvent('storage', { key, newValue: language }));
  }, { desktop: mode === 'local' || mode === 'remote', language });
}

function selection(input: Locator) {
  return input.evaluate(el => el instanceof HTMLTextAreaElement
    ? el.value.slice(el.selectionStart, el.selectionEnd) : getSelection()?.toString());
}

async function codeSelection(page: Page, mode: Mode, label: string) {
  const verify = await prepare(page, mode);
  const formatted = mode === 'remote' || mode === 'web';
  if (formatted) await switchMode(page, 'wysiwyg');
  const input = formatted ? rich(page) : body(page);
  await input.locator('p').first().click();
  await input.press('Control+f');
  const editor = frame(page);
  const query = editor.getByRole('searchbox');
  await query.fill('河畔书店');
  await query.press('F3');
  await expect(editor.locator('#note-find output')).toHaveText('2 / 2');
  await query.press('Escape');
  await expect.poll(() => selection(input)).toBe('河畔书店');
  for (const [language, name] of [['en', 'Writing modes'], ['ja', '執筆モード'], ['zh', '写作模式']]) {
    await changeLanguage(page, mode, language);
    const button = editor.getByRole('button', { name, exact: true });
    await expect(button).toBeVisible();
    await expect(input).toBeFocused();
    await expect.poll(() => selection(input)).toBe('河畔书店');
    await expect(editor.locator('#note-current-section')).toHaveText('路上随想');
    if (language === 'en') await capture(page, 'language-' + label + '-code', true);
    await button.click();
    await page.keyboard.press('Escape');
    await expect.poll(() => selection(input)).toBe('河畔书店');
  }
  verify();
  await page.keyboard.insertText('夜航图书馆');
  await expect(input.locator('table')).toContainText('河畔书店');
  await expect(input.locator('[data-type=code-block]')).toContainText('夜航图书馆');
  await page.keyboard.press('Control+z');
  await expect.poll(() => selection(input)).toBe('河畔书店');
}

for (const mode of ['local', 'remote', 'web', 'phone'] as const) {
  test(mode + ' keeps the selected code occurrence across language changes', async ({ page }) => {
    await codeSelection(page, mode, mode);
  });
}

if (process.env.NOTES_WEBKIT) test('iPhone WebKit keeps the selected code occurrence across languages', async () => {
  const browser = await webkit.launch();
  try {
    const page = await browser.newPage({ ...devices['iPhone 13'], locale: 'zh-CN', deviceScaleFactor: 1 });
    await codeSelection(page, 'phone', 'webkit');
  } finally { await browser.close(); }
});

function progress(input: Locator) {
  return input.evaluate(el => el.scrollTop / (el.scrollHeight - el.clientHeight));
}

test('keeps a split view selection, manual reading progress and title focus separate', async ({ page }) => {
  const verify = await prepare(page, 'web', chapters(48));
  await switchMode(page, 'sv');
  const input = source(page);
  await input.focus();
  await expect(frame(page).locator('.vditor-preview')).toContainText('第 48 站');
  await input.evaluate((el: HTMLTextAreaElement) => {
    const start = el.value.indexOf('第 19 站');
    el.setSelectionRange(start, start + 6, 'backward');
    el.scrollTop = .38 * (el.scrollHeight - el.clientHeight);
  });
  await expect.poll(() => selection(input)).toBe('第 19 站');
  await changeLanguage(page, 'web', 'en');
  await expect(frame(page).getByRole('button', { name: 'Word count' })).toBeVisible();
  await expect(input).toBeFocused();
  await expect.poll(() => selection(input)).toBe('第 19 站');
  expect(await input.evaluate((el: HTMLTextAreaElement) => el.selectionDirection)).toBe('backward');
  await expect.poll(() => progress(input)).toBeCloseTo(.38, 1);
  await expect(frame(page).locator('.vditor-preview')).toContainText('第 48 站');
  await expect.poll(() => progress(frame(page).locator('.vditor-preview'))).toBeCloseTo(.38, 1);
  await capture(page, 'language-web-split', true);
  await input.hover();
  await page.mouse.wheel(0, 2300);
  await expect.poll(() => progress(input)).toBeGreaterThan(.5);
  const at = await progress(input);
  await title(page).focus();
  await title(page).press('Control+a');
  await changeLanguage(page, 'web', 'ja');
  await expect(frame(page).getByRole('button', { name: '文字カウント' })).toBeVisible();
  await expect.poll(() => progress(input)).toBeCloseTo(at, 1);
  const preview = frame(page).locator('.vditor-preview');
  await expect(preview).toContainText('第 48 站');
  await expect.poll(() => progress(preview)).toBeCloseTo(at, 1);
  await expect(title(page)).toBeFocused();
  await expect(title(page)).toHaveValue('散步');
  await capture(page, 'language-web-title', true);
  verify();
});

test('rapid language changes wait for the IME to commit its candidate', async ({ page }) => {
  const verify = await prepare(page, 'web', '今天沿着河岸走。\n');
  const input = body(page);
  await input.press('Control+f');
  const query = frame(page).getByRole('searchbox');
  await query.fill('今天');
  await query.press('Escape');
  await expect.poll(() => selection(input)).toBe('今天');
  const session = await page.context().newCDPSession(page);
  try {
    await session.send('Input.imeSetComposition', { text: 'ming', selectionStart: 4, selectionEnd: 4 });
    await expect(input).toContainText('ming沿着河岸走');
    for (const language of ['en', 'ja', 'ru']) {
      const deferred = page.evaluate(() => new Promise<void>(resolve => {
        function receive(event: MessageEvent) {
          if (event.data?.type !== 'bookmark' || !event.data.composing) return;
          window.removeEventListener('message', receive);
          resolve();
        }
        window.addEventListener('message', receive);
      }));
      await changeLanguage(page, 'web', language);
      await deferred;
    }
    await expect(input).toBeFocused();
    await expect(input).toContainText('ming沿着河岸走');
    verify();
    await session.send('Input.insertText', { text: '明天' });
  } finally { await session.detach(); }
  await expect(frame(page).getByRole('button', { name: 'Режимы письма' })).toBeVisible();
  await expect(input).toBeFocused();
  await expect(input.locator('p')).toHaveText('明天沿着河岸走。');
  await page.keyboard.insertText('清晨');
  await expect(input.locator('p')).toHaveText('明天清晨沿着河岸走。');
  await capture(page, 'language-web-ime', true);
});

test('a second note never inherits a delayed selection from the first', async ({ page }) => {
  await prepare(page, 'web', chapters(48));
  const input = body(page);
  await input.locator('p').last().click();
  await page.keyboard.press('End');
  await page.keyboard.press('Shift+Home');
  await expect.poll(() => selection(input)).toBeTruthy();
  await page.locator('.notes-editor').evaluate(el => {
    const original = el as HTMLIFrameElement;
    window.addEventListener('message', event => {
      if (event.source === original.contentWindow && event.data?.type === 'bookmark') {
        event.stopImmediatePropagation();
        Reflect.set(window, 'delayedBookmark', event.data);
      }
    }, true);
  });
  await changeLanguage(page, 'web', 'en');
  await expect.poll(() => page.evaluate(() => !!Reflect.get(window, 'delayedBookmark'))).toBe(true);
  await page.locator('.notes-add').click();
  await expect(title(page)).toHaveValue('');
  await title(page).focus();
  await expect(input).toHaveText('');
  await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', {
    origin: 'null', data: Reflect.get(window, 'delayedBookmark'),
  })));
  await changeLanguage(page, 'web', 'ja');
  await expect(frame(page).getByRole('button', { name: '執筆モード' })).toBeVisible();
  await expect(title(page)).toBeFocused();
  await expect(input).toHaveText('');
  expect(await selection(input)).toBe('');
  await expect(input).toHaveJSProperty('scrollTop', 0);
});

test('an empty note remains ready for the first keystroke after a language change', async ({ page }) => {
  await prepare(page, 'web');
  await page.locator('.notes-add').click();
  const input = body(page);
  await expect(input).toHaveText('');
  await input.click();
  await changeLanguage(page, 'web', 'en');
  await expect(frame(page).getByRole('button', { name: 'Writing modes' })).toBeVisible();
  await expect(input).toBeFocused();
  await page.keyboard.insertText('从这里开始');
  await expect(input).toHaveText('从这里开始');
  await expect(title(page)).toHaveValue('');
  await capture(page, 'language-web-first', true);
});

test('changing between wide and phone toolbars keeps the active paragraph', async ({ page }) => {
  const verify = await prepare(page, 'web', chapters(40));
  const input = body(page);
  const paragraph = input.locator('p').nth(44);
  await paragraph.click();
  await page.keyboard.press('End');
  await page.keyboard.press('Shift+Home');
  const selected = await selection(input);
  expect(selected).toBe('窗前的光线正好，翻开手里的书。');
  for (const width of [390, 1360]) {
    await page.setViewportSize({ width, height: 810 });
    await expect(frame(page).locator('html')).toHaveClass(width === 390 ? /mobile/ : /^(?!.*mobile)/);
    await expect(input).toBeFocused();
    await expect.poll(() => selection(input)).toBe(selected);
    await expect(paragraph).toBeInViewport();
    await expect(frame(page).locator('#note-current-section')).toHaveText('第 23 站 · 河畔书店');
    await capture(page, 'language-web-resized-' + width, true);
  }
  verify();
});

test('a narrow window follows a typing caret and lets the writer scroll away to read', async ({ page }) => {
  const verify = await prepare(page, 'web', chapters(40));
  const input = body(page);
  const paragraph = input.locator('p').nth(44);
  const section = frame(page).locator('#note-current-section');
  await paragraph.click();
  await page.keyboard.press('End');
  await expect(section).toHaveText('第 23 站 · 河畔书店');
  await page.setViewportSize({ width: 390, height: 810 });
  await expect(frame(page).locator('html')).toHaveClass(/mobile/);
  await expect(input).toBeFocused();
  await expect(paragraph).toBeInViewport();
  await expect(section).toHaveText('第 23 站 · 河畔书店');
  await capture(page, 'language-phone-caret', true);
  await input.hover();
  await page.mouse.wheel(0, 2700);
  await expect(paragraph).not.toBeInViewport();
  const before = await progress(input);
  await changeLanguage(page, 'phone', 'en');
  await expect(frame(page).getByRole('button', { name: 'Writing modes' })).toBeVisible();
  await expect.poll(() => progress(input)).toBeCloseTo(before, 2);
  await expect(paragraph).not.toBeInViewport();
  await page.setViewportSize({ width: 1360, height: 810 });
  await expect(frame(page).locator('html')).not.toHaveClass(/mobile/);
  await expect(input).toBeFocused();
  await expect.poll(() => progress(input)).toBeCloseTo(before, 1);
  await expect(paragraph).not.toBeInViewport();
  verify();
  await page.keyboard.insertText('日记');
  await expect(paragraph).toHaveText('窗前的光线正好，翻开手里的书。日记');
});

test('wrapping a long introduction keeps short paragraphs in view while editing and reading', async ({ page }) => {
  const longText = '河边的长椅已经坐满了人，远处的桥上开过一辆公交车。'.repeat(60);
  const notes = Array.from({ length: 75 }, (_, i) => '路标 ' + (i + 1)).join('\n\n');
  const verify = await prepare(page, 'web', ['# 沿途所见', longText, '## 速记', notes].join('\n\n'));
  const input = body(page);
  const paragraph = (index: number) => input.locator('p').nth(index);
  await paragraph(28).click();
  await page.keyboard.press('End');
  await page.setViewportSize({ width: 390, height: 810 });
  await expect(frame(page).locator('html')).toHaveClass(/mobile/);
  await expect(input).toBeFocused();
  await expect(paragraph(28)).toBeInViewport();
  await capture(page, 'language-phone-short', true);
  await paragraph(62).evaluate(el => el.scrollIntoView({ block: 'center' }));
  await expect(paragraph(28)).not.toBeInViewport();
  await expect(paragraph(62)).toBeInViewport();
  await page.setViewportSize({ width: 1360, height: 810 });
  await expect(frame(page).getByRole('button', { name: '写作模式' })).toBeVisible();
  await expect(frame(page).locator('html')).not.toHaveClass(/mobile/);
  await expect(paragraph(28)).not.toBeInViewport();
  await expect(paragraph(62)).toBeInViewport();
  await capture(page, 'language-web-reading', true);
  verify();
  await page.keyboard.insertText('，回家');
  await expect(paragraph(28)).toHaveText('路标 28，回家');
});

test('a language change while away keeps the previous reading position on return', async ({ page }) => {
  const verify = await prepare(page, 'web', chapters(40));
  const input = body(page);
  const paragraph = input.locator('p').nth(44);
  await paragraph.evaluate(el => el.scrollIntoView({ block: 'center' }));
  await expect(paragraph).toBeInViewport();
  const reading = await progress(input);
  await page.locator('.desktop-sidebar').getByRole('button', { name: '发现', exact: true }).click();
  await expect(page.locator('.notes-page')).toBeHidden();
  await changeLanguage(page, 'web', 'en');
  await page.getByRole('button', { name: 'Notes', exact: true }).click({ timeout: 7000 });
  await expect(frame(page).getByRole('button', { name: 'Writing modes' })).toBeVisible();
  await expect(paragraph).toBeInViewport();
  await expect.poll(() => progress(input)).toBeCloseTo(reading, 2);
  verify();
});

test('an edit to the title while the new editor loads wins over an earlier body selection', async ({ page }) => {
  const verify = await prepare(page, 'local');
  const input = body(page);
  await input.locator('p').first().click();
  await page.keyboard.press('End');
  await page.keyboard.press('Shift+Home');
  await expect.poll(() => selection(input)).toBeTruthy();
  const script = '**/assets/notes/editor.js';
  let intercepted!: (route: Route) => void;
  const blocked = new Promise<Route>(resolve => { intercepted = resolve; });
  await page.route(script, route => intercepted(route), { times: 1 });
  await changeLanguage(page, 'local', 'en');
  const request = await blocked;
  await title(page).focus();
  await page.keyboard.press('End');
  await request.continue();
  await expect(frame(page).getByRole('button', { name: 'Writing modes' })).toBeVisible();
  await expect(title(page)).toBeFocused();
  verify();
  await page.keyboard.insertText('日记');
  await expect(title(page)).toHaveValue('散步日记');
  await expect(input).not.toContainText('日记');
});

test('a second language change while the first editor initializes keeps its selection', async ({ page }) => {
  const verify = await prepare(page, 'web', '沿河漫步。\n');
  const input = body(page);
  await input.locator('p').click();
  await page.keyboard.press('End');
  await page.keyboard.press('Shift+Home');
  await expect.poll(() => selection(input)).toBe('沿河漫步。');
  // Deliver the second request in the gap between the frame handshake and its first render.
  await page.addInitScript(() => {
    let pending: unknown;
    window.addEventListener('message', event => {
      if (event.source !== window.parent) return;
      const data = event.data;
      if (data?.type === 'render' && data.locale === 'en_US' && data.markdown) {
        event.stopImmediatePropagation();
        pending = data;
        document.documentElement.dataset.starting = 'true';
      }
      if (data?.type === 'bookmark' && pending) {
        setTimeout(() => Reflect.get(window, 'receiveNote')(pending), 0);
      }
    }, true);
  });
  await changeLanguage(page, 'web', 'en');
  await expect(frame(page).locator('html[data-starting]')).toHaveCount(1);
  await changeLanguage(page, 'web', 'ja');
  await expect(frame(page).getByRole('button', { name: '執筆モード' })).toBeVisible();
  await expect(input).toBeFocused();
  await expect.poll(() => selection(input)).toBe('沿河漫步。');
  verify();
});

for (const dark of [false, true]) {
  test('phone ' + (dark ? 'dark' : 'light') + ' keeps hardware keyboard input in the note across locales',
    async ({ page }) => {
      const mode = 'phone';
      await page.setViewportSize({ width: 393, height: 810 });
      await startNotes(page, { mode, dark, size: dark ? 18 : 14, cloud: new Directory() });
      await visit(page, mode);
      const name = dark ? 'Language2' : 'Language1';
      await create(page, name, 'Walk.Weekend');
      const input = body(page);
      const shot = (step: string) => capture(page, 'phone-lang-' + (dark ? 'dark' : 'light') + '-' + step, true);
      await input.press('Control+f');
      const query = frame(page).getByRole('searchbox');
      await query.fill('Weekend');
      await expect(frame(page).locator('#note-find output')).toHaveText('1 / 1');
      await query.press('Escape');
      const restore = async (language: string, label: string, step: string) => {
        await changeLanguage(page, mode, language);
        await expect(frame(page).getByRole('button', { name: label, exact: true })).toBeVisible();
        await expect(input).toBeFocused();
        await expect.poll(() => selection(input)).toBe('Weekend');
        await expect(title(page)).toHaveValue(name);
        await shot(step);
      };
      await restore('en', 'Writing modes', 'english');
      await page.keyboard.type('X');
      await expect(input).toHaveText('Walk.X');
      await shot('edited');
      await page.keyboard.press('Control+z');
      await expect.poll(() => selection(input)).toBe('Weekend');
      await shot('undo');
      await restore('ja', '執筆モード', 'japanese');
      await restore('zh', '写作模式', 'chinese');
      await page.keyboard.type('Y');
      await expect(input).toHaveText('Walk.Y');
      await expect(title(page)).toHaveValue(name);
      await shot('replace');
      await page.keyboard.press('Control+z');
      await expect(input).toHaveText('Walk.Weekend');
      await back(page);
      await expect(page.locator('.notes-row').filter({ hasText: name })).toBeVisible();
      await shot('back');
    });
}
