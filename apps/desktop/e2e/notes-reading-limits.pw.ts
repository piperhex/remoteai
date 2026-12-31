import { expect, test, type Locator, type Page } from '@playwright/test';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';
import { body, capture, frame, switchMode } from './notes-support';
import { chapters, list, outline, readNote, rich, source, stats, writing } from './notes-reading-support';

test.use({ hasTouch: true, launchOptions: testBrowserLaunchOptions({
  args: ['--blink-settings=caretBrowsingEnabled=true'], ignoreDefaultArgs: ['--hide-scrollbars'],
}) });

async function expectFits(control: Locator) {
  await expect(control).toBeVisible();
  const exceeds = await control.evaluate(el => el.scrollWidth - el.clientWidth);
  expect(exceeds).toBeLessThanOrEqual(1);
}

test('a small phone counts Unicode characters in a long selection across batch boundaries', async ({ page }) => {
  await readNote(page, { mode: 'phone', width: 320, size: 24, markdown: '# 早上的路线 · 沿着河岸散步\n' });
  const bar = frame(page).locator('.note-reading');
  const find = frame(page).getByRole('button', { name: '查找' });
  for (const control of [bar, outline(page), find, writing(page), stats(page)]) await expectFits(control);
  await capture(page, 'reading-phone-320-24', true);
  await switchMode(page, 'sv', true);
  const field = source(page);
  const text = 'road '.repeat(6553) + 'edge' + '河'.repeat(32766) + '😀 きれい team’s café\n';
  const words = String(6553 + 1 + 32766 + 3 + 2);
  await field.fill(text);
  await field.press('Control+a');
  await expect(stats(page).locator('bdi')).toHaveText(words + ' / ' + words);
  await expectFits(bar);
  await expectFits(stats(page).locator('bdi'));
  await stats(page).tap();
  const summary = frame(page).getByRole('dialog', { name: '字数统计' });
  await expectFits(summary);
  const totals = [words, String([...text].length), '2', '158 分钟'];
  await expect(summary.locator('tbody td')).toHaveText(totals.flatMap(value => [value, value]));
  for (const cell of await summary.locator('tbody td').all()) {
    const lines = await cell.evaluate(el => el.clientHeight / parseFloat(getComputedStyle(el).lineHeight));
    expect(lines).toBeLessThan(1.1);
  }
  await capture(page, 'reading-phone-long-selection', true);
  await page.keyboard.press('Escape');
  await field.fill('');
  await expect(stats(page).locator('bdi')).toHaveText('0');
  await field.fill('重写');
  await expect(stats(page).locator('bdi')).toHaveText('2');
});

test('the reading controls follow language changes, fallback and the current document', async ({ page }) => {
  const verify = await readNote(page, { mode: 'web', width: 980, size: 18 });
  const languages = [
    ['en', 'Outline', 'Word count', 'Writing modes'],
    ['ru', 'Оглавление', 'Статистика текста', 'Режимы письма'],
    ['ja', 'アウトライン', '文字カウント', '執筆モード'],
    ['unknown', '大纲', '字数统计', '写作模式'],
  ];
  for (const [language, outlineName, countName, modesName] of languages) {
    await page.evaluate(next => {
      const key = 'codex-switch.web.language.v1';
      localStorage.setItem(key, next);
      window.dispatchEvent(new StorageEvent('storage', { key, newValue: next }));
    }, language);
    const button = (name: string) => frame(page).getByRole('button', { name, exact: true });
    await expect(button(outlineName)).toBeVisible();
    await expect(button(countName)).toBeVisible();
    await button(modesName).click();
    const dialog = frame(page).getByRole('dialog', { name: modesName });
    await expect(dialog.getByRole('switch')).toHaveCount(2);
    await expect(dialog).not.toContainText('client.notes.');
    await expectFits(dialog);
    await capture(page, 'reading-lang-' + language, true);
    await page.keyboard.press('Escape');
    await expect(body(page)).toContainText('沿河往西走');
  }
  verify();
});

test('counts mixed writing, dates, identifiers and task markers consistently', async ({ page }) => {
  await readNote(page, { mode: 'web', markdown: '- [ ] A\n- [ ] B\n- [ ] C' });
  const amount = stats(page).locator('bdi');
  await expect(amount).toHaveText('3');
  await body(page).locator('input[type=checkbox]').first().click();
  await switchMode(page, 'sv');
  const field = source(page);
  await expect(field).toHaveValue(/^- \[[xX]\] +A\n- \[ \] +B\n- \[ \] +C\n?$/);
  await expect(amount).toHaveText('3');
  const samples = [
    ['07:30 09:00 12345 2026-12-26', '6'],
    ['甲。乙。丙。丁。戊。', '5'],
    ['甲，乙，丙，丁，戊，', '10'],
    ['- [x] A\n- [X] B\n- [ ] C', '3'],
    ['alpha_beta camelCase object.property state-of-the-art', '5'],
    ['console.log(stops.join(" → "))', '3'],
    ['正文中的 [x] 也是内容', '9'],
  ];
  for (const [sample, count] of samples) {
    await field.fill(sample);
    await expect(amount).toHaveText(count);
  }
});

test('a docked outline adapts to resizing and does not erase manual reading progress', async ({ page }) => {
  const verify = await readNote(page, { mode: 'local', markdown: chapters(50) });
  await outline(page).click();
  await body(page).locator('p').first().click();
  await body(page).hover();
  await page.mouse.wheel(0, 2700);
  await expect(outline(page).locator('bdi')).not.toHaveText('第 1 站 · 河畔书店');
  const ratio = (view: Locator) => view.evaluate(el => el.scrollTop / (el.scrollHeight - el.clientHeight));
  const start = await ratio(body(page));
  expect(start).toBeGreaterThan(.1);
  await switchMode(page, 'sv');
  await expect.poll(() => ratio(source(page))).toBeCloseTo(start, 1);
  await expect(list(page)).toBeHidden();
  await page.setViewportSize({ width: 1660, height: 890 });
  await expect(list(page)).toBeVisible();
  await page.setViewportSize({ width: 970, height: 720 });
  await expect(list(page)).toBeHidden();
  await expect.poll(() => ratio(source(page))).toBeCloseTo(start, 1);
  await outline(page).click();
  await expect(frame(page).getByRole('dialog', { name: '大纲' })).toBeVisible();
  await page.keyboard.press('Escape');
  await switchMode(page, 'ir');
  await expect.poll(() => ratio(body(page))).toBeCloseTo(start, 1);
  verify();
});

for (const size of [14, 24]) {
  test('web keeps the sidebar toggle clear and the current paragraph visible at ' + size + 'px', async ({ page }) => {
    const verify = await readNote(page, { mode: 'web', width: 1000, size, dark: size === 24, markdown: chapters(40) });
    const heading = page.locator('.desktop-sidebar-heading');
    const toggle = heading.getByRole('button');
    const brand = heading.locator('.brand-lockup b');
    const paragraph = body(page).locator('p').nth(44);
    await paragraph.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await expect(paragraph).toBeInViewport();
    const editor = page.locator('.notes-editor');
    const width = () => editor.evaluate(el => el.clientWidth);
    const initial = await width();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await expect(toggle).toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
    await expectFits(brand);
    const text = (await brand.boundingBox())!;
    expect(text.x + text.width).toBeLessThan((await toggle.boundingBox())!.x);
    await capture(page, 'sidebar-web-' + size + '-open', true);
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect.poll(width).toBeGreaterThan(initial);
    await expect(paragraph).toBeInViewport();
    await capture(page, 'sidebar-web-' + size + '-collapsed', true);
    await toggle.press('Enter');
    await expect.poll(width).toBe(initial);
    await expect(paragraph).toBeInViewport();
    verify();
  });
}

function lineDistance(input: Locator) {
  return input.evaluate(el => {
    const view = el.parentElement!.getBoundingClientRect();
    const caret = getSelection()!.getRangeAt(0).getBoundingClientRect();
    return Math.abs(caret.top + caret.height / 2 - view.top - view.height / 2);
  });
}

async function resizeEditor(page: Page, input: Locator, height: number) {
  const before = await input.evaluate(el => el.clientHeight);
  await page.setViewportSize({ width: page.viewportSize()!.width, height });
  await expect.poll(() => input.evaluate(el => el.clientHeight)).not.toBe(before);
  // Let the editor finish its ResizeObserver and animation frame before checking manual scroll.
  await input.evaluate(() => new Promise<void>(done => {
    requestAnimationFrame(() => requestAnimationFrame(() => done()));
  }));
}

for (const mode of ['local', 'remote', 'web', 'phone'] as const) {
  test(mode + ' keeps a long writing line centered on resize and respects manual scrolling', async ({ page }) => {
    const phone = mode === 'phone';
    const dark = phone || mode === 'remote';
    const formatted = phone || mode === 'web';
    await readNote(page, { mode, dark, size: dark ? 18 : 14, markdown: chapters(40) });
    if (formatted) await switchMode(page, 'wysiwyg', phone);
    const input = formatted ? rich(page) : body(page);
    await input.locator('p').nth(40).click();
    await page.keyboard.press('End');
    await writing(page).click();
    await frame(page).getByRole('switch', { name: '打字机模式' }).click();
    await page.keyboard.press('Escape');
    await page.keyboard.insertText('日落。');
    const current = outline(page).locator('bdi');
    const centered = async () => {
      await expect.poll(() => lineDistance(input)).toBeLessThan(3);
      await expect(current).toContainText('第 21 站');
    };
    await expect(stats(page).locator('bdi')).toHaveText('1802');
    await centered();
    const height = page.viewportSize()!.height;
    await resizeEditor(page, input, 485);
    await centered();
    await capture(page, 'writing-' + mode + '-resized', true);
    await resizeEditor(page, input, height);
    await centered();
    await page.keyboard.press('ArrowUp');
    await centered();
    await page.keyboard.press('ArrowDown');
    await centered();
    await input.hover();
    await page.mouse.wheel(0, 900);
    await expect.poll(() => lineDistance(input)).toBeGreaterThan(600);
    await expect(current).not.toContainText('第 21 站');
    const reading = await current.textContent();
    await resizeEditor(page, input, 570);
    await expect.poll(() => lineDistance(input)).toBeGreaterThan(400);
    await expect(current).toHaveText(reading!);
    await page.keyboard.insertText('晚风。');
    await centered();
    await expect(input).toContainText('晚风。');
  });
}

for (const mode of ['local', 'phone'] as const) {
  test(mode + ' centers the first lines through viewport changes without adding blank lines', async ({ page }) => {
    const phone = mode === 'phone';
    await readNote(page, { mode, dark: phone, size: phone ? 18 : 14, markdown: '出发\n' });
    if (phone) await switchMode(page, 'wysiwyg', true);
    const input = phone ? rich(page) : body(page);
    await input.locator('p').first().click();
    await page.keyboard.press('End');
    await writing(page).click();
    const option = frame(page).getByRole('switch', { name: '打字机模式' });
    await option.click();
    await page.keyboard.press('Escape');
    const distance = () => lineDistance(input);
    await page.keyboard.insertText('。');
    await expect.poll(distance).toBeLessThan(3);
    await capture(page, 'writing-' + mode + '-first', true);
    await page.setViewportSize(phone ? { width: 393, height: 498 } : { width: 994, height: 585 });
    await expect.poll(distance).toBeLessThan(3);
    await page.keyboard.press('Enter');
    await page.keyboard.insertText('一路向西。');
    await expect.poll(distance).toBeLessThan(3);
    await expect(stats(page).locator('bdi')).toHaveText('6');
    await capture(page, 'writing-' + mode + '-short', true);
    await writing(page).click();
    await option.click();
    await page.keyboard.press('Escape');
    await expect(input.locator('p').first()).toBeInViewport();
    await switchMode(page, 'sv', phone);
    await expect(source(page)).toHaveValue('出发。\n\n一路向西。\n');
  });
}
