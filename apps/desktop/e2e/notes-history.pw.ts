import { devices, expect, test, webkit, type Locator, type Page } from '@playwright/test';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';
import { body, capture, frame, switchMode } from './notes-support';
import { readNote, rich, source, stats, writing } from './notes-reading-support';

test.use({ hasTouch: true, launchOptions: testBrowserLaunchOptions({
  args: ['--blink-settings=caretBrowsingEnabled=true'], ignoreDefaultArgs: ['--hide-scrollbars'],
}) });

async function enterCandidate(page: Page) {
  const session = await page.context().newCDPSession(page);
  try {
    for (const text of ['m', 'ming']) {
      await session.send('Input.imeSetComposition', {
        text, selectionStart: text.length, selectionEnd: text.length,
      });
      // Pause long enough for a normal edit to have entered the editor's history.
      await page.clock.fastForward(200);
    }
    await session.send('Input.insertText', { text: '明天' });
  } finally { await session.detach(); }
}

function requestHistory(input: Locator, type: 'historyUndo' | 'historyRedo') {
  return input.evaluate((target, inputType) => {
    const event = new InputEvent('beforeinput', { inputType, bubbles: true, cancelable: true });
    target.dispatchEvent(event);
    return event.defaultPrevented;
  }, type);
}

function selected(input: Locator) {
  return input.evaluate(el => el instanceof HTMLTextAreaElement
    ? el.value.slice(el.selectionStart, el.selectionEnd) : getSelection()?.toString());
}

for (const mode of ['ir', 'wysiwyg', 'sv'] as const) {
  test(mode + ' restores the original IME selection across history controls', async ({ page }) => {
    await page.clock.install();
    await readNote(page, { mode: 'phone', markdown: '今天沿着河岸走。\n' });
    if (mode !== 'ir') await switchMode(page, mode);
    const input = { ir: body, wysiwyg: rich, sv: source }[mode](page);
    const text = () => input.evaluate(el => el instanceof HTMLTextAreaElement ? el.value : el.textContent);
    await input.press('Control+f');
    const query = frame(page).getByRole('searchbox');
    await query.fill('今天');
    await query.press('Escape');
    expect(await selected(input)).toBe('今天');
    await enterCandidate(page);
    await expect.poll(text).toContain('明天沿着河岸走。');
    await input.press('Control+z');
    await expect.poll(text).toContain('今天沿着河岸走。');
    expect(await selected(input)).toBe('今天');
    await expect(stats(page).locator('bdi')).toHaveText('2 / 7');
    expect(await requestHistory(input, 'historyRedo')).toBe(true);
    await expect.poll(text).toContain('明天沿着河岸走。');
    expect(await requestHistory(input, 'historyUndo')).toBe(true);
    expect(await selected(input)).toBe('今天');
    await page.keyboard.insertText('昨天');
    await frame(page).locator('.vditor-toolbar [data-type=undo]').click();
    expect(await selected(input)).toBe('今天');
    await input.press('Control+y');
    await expect.poll(text).toContain('昨天沿着河岸走。');
  });
}

test('native history stays local to the active field and respects composition', async ({ page }) => {
  const verify = await readNote(page, { mode: 'web' });
  const input = body(page);
  await input.press('Control+f');
  const query = frame(page).getByRole('searchbox');
  await query.fill('河岸');
  expect(await requestHistory(query, 'historyUndo')).toBe(false);
  await query.press('Escape');
  await input.dispatchEvent('compositionstart');
  expect(await requestHistory(input, 'historyUndo')).toBe(false);
  await input.dispatchEvent('compositionend');
  verify();
});

function selectionColors(target: Locator) {
  return target.evaluate(element => {
    const style = getComputedStyle(element, '::selection');
    // Resolve color-mix and the surrounding paper as the browser does, without parsing CSS color strings.
    const context = document.createElement('canvas').getContext('2d')!;
    context.fillStyle = getComputedStyle(document.body).backgroundColor;
    context.fillRect(0, 0, 2, 1);
    context.fillStyle = style.color;
    context.fillRect(0, 0, 1, 1);
    context.fillStyle = style.backgroundColor;
    context.fillRect(1, 0, 1, 1);
    const pixels = context.getImageData(0, 0, 2, 1).data;
    const luminance = (start: number) => {
      const [r, g, b] = Array.from(pixels.slice(start, start + 3), byte => {
        const c = byte / 255;
        return c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4;
      });
      return .2126 * r + .7152 * g + .0722 * b;
    };
    const [low, high] = [luminance(0), luminance(4)].sort((a, b) => a - b);
    return { background: style.backgroundColor, contrast: (high + .05) / (low + .05) };
  });
}

for (const mode of ['local', 'remote', 'web', 'phone'] as const) {
  test(mode + ' has readable dark selections and preserves forced colors', async ({ page }) => {
    const size = mode === 'remote' || mode === 'phone' ? 18 : 14;
    const verify = await readNote(page, { mode, dark: true, size });
    const input = body(page);
    const query = frame(page).getByRole('searchbox');
    const word = input.locator('strong').first();
    await input.press('Control+f');
    await query.fill('带上相机');
    await expect(frame(page).locator('#note-match-count')).toHaveText('1 / 1');
    expect((await selectionColors(query)).contrast).toBeGreaterThanOrEqual(4.5);
    await query.press('Escape');
    await expect(stats(page).locator('bdi')).toHaveText('4 / 170');
    expect(await selected(input)).toBe('带上相机');
    const colors = await selectionColors(word);
    expect(colors.contrast).toBeGreaterThanOrEqual(4.5);
    await capture(page, 'keys-' + mode + '-selected', true);
    await page.emulateMedia({ forcedColors: 'active' });
    await expect.poll(async () => (await selectionColors(word)).background).not.toBe(colors.background);
    expect(await selected(input)).toBe('带上相机');
    await capture(page, 'keys-' + mode + '-forced', true);
    verify();
  });
}

async function checkPanelReturn(page: Page, modifier: 'Meta' | 'Control') {
  const verify = await readNote(page, { mode: 'phone', dark: true, size: 18 });
  const input = body(page);
  const section = frame(page).locator('#note-current-section');
  const query = frame(page).getByRole('searchbox');
  await input.locator('p').first().tap();
  await page.keyboard.press(modifier + '+f');
  await query.fill('stops');
  await query.press('Escape');
  await expect(section).toHaveText('路上随想');
  await expect(stats(page).locator('bdi')).toHaveText('1 / 170');
  const top = await input.evaluate(el => el.scrollTop);
  expect(top).toBeGreaterThan(0);
  for (let step = 0; step < 6; step++) {
    const button = step % 2 === 0 ? stats(page) : writing(page);
    await button.tap();
    const dialog = frame(page).getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(section).toHaveText('路上随想');
    await page.keyboard.press('Escape');
    await expect(input).toBeFocused();
    // WebKit scrolls the editable area after focus returns. Check after the next paint.
    const position = await input.evaluate(el => new Promise<number>(resolve =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve(el.scrollTop)))));
    expect(position).toBeCloseTo(top, 0);
    await expect(section).toHaveText('路上随想');
    expect(await selected(input)).toBe('stops');
  }
  verify();
  await page.keyboard.insertText('places');
  await expect(input.locator('.vditor-ir__marker--pre > code')).toContainText('const places');
  await page.keyboard.press(modifier + '+z');
  await expect.poll(() => selected(input)).toBe('stops');
  await expect(section).toHaveText('路上随想');
  await expect(stats(page).locator('bdi')).toHaveText('1 / 170');
  await expect.poll(() => input.evaluate(el => el.scrollTop)).toBeCloseTo(top, 0);
}

test('reading panels preserve the selected code and section on a phone', async ({ page }) => {
  await checkPanelReturn(page, 'Control');
});

test('navigating immediately after closing statistics takes precedence over scroll restoration', async ({ page }) => {
  const verify = await readNote(page, { mode: 'phone', size: 18 });
  const input = body(page);
  await input.press('Control+f');
  const query = frame(page).getByRole('searchbox');
  await query.fill('stops');
  await query.press('Escape');
  expect(await selected(input)).toBe('stops');
  await stats(page).tap();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+Home');
  await expect(frame(page).locator('#note-current-section')).toHaveText('城市漫步手记');
  await expect(input.locator('h1')).toBeInViewport();
  expect(await selected(input)).toBe('');
  verify();
});

if (process.env.NOTES_WEBKIT) test('iPhone WebKit stays at the selected code after Escape', async () => {
  const browser = await webkit.launch();
  try {
    const page = await browser.newPage({ ...devices['iPhone 13'], locale: 'zh-CN', deviceScaleFactor: 1 });
    await checkPanelReturn(page, 'Meta');
  } finally { await browser.close(); }
});
