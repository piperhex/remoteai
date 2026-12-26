import { devices, expect, test, webkit, type Locator, type Page } from '@playwright/test';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';
import { swipeToEnd } from './mind-map-support';
import { body, capture, frame, switchMode, title, visit, type Mode } from './notes-support';
import {
  chapters, list, outline, preview, readNote, recordCodeCopies, rich, source, stats, walk, writing,
} from './notes-reading-support';

test.use({ hasTouch: true, launchOptions: testBrowserLaunchOptions({
  args: ['--blink-settings=caretBrowsingEnabled=true'], ignoreDefaultArgs: ['--hide-scrollbars'],
}) });

async function selectRun(target: Locator) {
  await target.evaluate(node => {
    const text = node.firstChild!;
    window.getSelection()!.setBaseAndExtent(text, text.textContent!.length, text, 0);
  });
}

async function statistics(page: Page, label: string) {
  const button = stats(page);
  const dialog = frame(page).getByRole('dialog', { name: '字数统计' });
  await expect(button.locator('bdi')).toHaveText('170');
  await button.click();
  await expect(dialog.locator('td:visible')).toHaveText(['170', String([...walk].length), '31', '1 分钟']);
  await capture(page, label + '-stats', true);
  await page.keyboard.press('Escape');
  await body(page).locator('strong').first().click();
  await selectRun(body(page).locator('strong').first());
  await expect(button.locator('bdi')).toHaveText('4 / 170');
  await button.click();
  await expect(dialog.locator('tbody tr').first().locator('td')).toHaveText(['4', '170']);
  await capture(page, label + '-selected', true);
  await dialog.getByRole('button', { name: '关闭' }).click();
  await expect(dialog).toBeHidden();
  await expect.poll(() => body(page).evaluate(() => getSelection()?.toString())).toBe('带上相机');
}

async function navigate(page: Page, mode: Mode, label: string, docked: boolean) {
  const touch = mode === 'phone';
  const click = (target: Locator) => touch ? target.tap() : target.click();
  const control = outline(page);
  await click(control);
  const rows = list(page).getByRole('button');
  await expect(rows.locator('bdi')).toHaveText(['城市漫步手记', '早上的路线', '行程安排', '路上随想', '返程']);
  await expect(rows.first()).toHaveAttribute('aria-current', 'location');
  await expect(rows.first()).toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
  const panel = list(page).locator('..');
  await expect(panel).toHaveAttribute('id', docked ? 'note-contents' : 'note-outline');
  expect(await panel.evaluate(el => el.scrollHeight <= el.clientHeight && el.scrollWidth <= el.clientWidth)).toBe(true);
  await capture(page, label + '-outline', true);
  await click(rows.last());
  await expect(body(page).locator('h2').last()).toBeInViewport();
  await expect(control.locator('bdi')).toHaveText('返程');
  await expect(control).toHaveAttribute('aria-expanded', String(docked));
  await capture(page, label + '-jump', true);
  if (docked) await control.click();
  await body(page).locator('p').last().click();
  await expect(body(page)).not.toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
  await page.keyboard.press('End');
  await switchMode(page, 'sv', touch);
  await expect(source(page)).not.toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
  await expect(preview(page)).toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
  await expect(preview(page).locator('h2').last()).toBeInViewport();
  await expect(source(page)).toHaveJSProperty('selectionStart', (await source(page).inputValue()).trimEnd().length);
  await capture(page, label + '-split', true);
  await click(control);
  await click(rows.first());
  await expect(preview(page).locator('h1')).toBeInViewport();
  await expect(source(page)).toHaveJSProperty('selectionStart', 2);
  await switchMode(page, 'wysiwyg', touch);
  await expect(rich(page).locator('h1')).toBeInViewport();
  await click(control);
  await click(rows.nth(3));
  await expect(rich(page).locator('h3')).toBeInViewport();
  await expect(control.locator('bdi')).toHaveText('路上随想');
  await capture(page, label + '-rich', true);
}

async function readSample(page: Page, mode: Mode, label: string) {
  const dark = mode === 'remote' || mode === 'phone';
  const verify = await readNote(page, { mode, dark, size: dark ? 18 : 14, width: mode === 'remote' ? 994 : undefined });
  await expect(outline(page).locator('bdi')).toHaveText('城市漫步手记');
  if (mode === 'remote') {
    const controls = frame(page).locator('.vditor-toolbar__item > button:visible');
    const lines = await controls.evaluateAll(items =>
      new Set(items.map(item => item.getBoundingClientRect().top)).size);
    expect(lines).toBe(1);
  }
  await capture(page, label + '-sample', true);
  await navigate(page, mode, label, mode === 'local' || mode === 'web');
  if (await list(page).isVisible()) await outline(page).click();
  await switchMode(page, 'ir', mode === 'phone');
  await statistics(page, label);
  await body(page).press('Control+s');
  await expect(page.locator('.notes-status')).toContainText('本机副本');
  verify();
}

for (const mode of ['local', 'remote', 'web', 'phone'] as const) {
  test(mode + ' navigates all three modes and counts a selection without editing', async ({ page }) => {
    await readSample(page, mode, 'reading-' + mode);
  });

  test(mode + ' keeps the writing line centered and remembers opt-in paragraph focus', async ({ page }) => {
    const dark = mode === 'remote' || mode === 'phone';
    const verify = await readNote(page, { mode, markdown: chapters(20), dark, size: dark ? 18 : 14 });
    const label = 'writing-' + mode;
    const paragraph = body(page).locator('p').nth(20);
    await paragraph.click();
    await page.keyboard.press('End');
    const dialog = frame(page).getByRole('dialog', { name: '写作模式' });
    await writing(page).click();
    const focus = dialog.getByRole('switch', { name: '专注模式' });
    const typewriter = dialog.getByRole('switch', { name: '打字机模式' });
    for (const control of [focus, typewriter]) {
      await expect(control).not.toBeChecked();
      await control.click();
      await expect(control).toBeChecked();
    }
    await capture(page, label + '-modes', true);
    await page.keyboard.press('Escape');
    await expect(body(page)).toBeFocused();
    verify();
    await page.keyboard.insertText('微风吹动书页。');
    await expect(paragraph).toContainText('微风吹动书页。');
    await writing(page).hover();
    await expect(body(page).locator('h2').nth(10)).toHaveCSS('opacity', '0.48');
    await expect(paragraph).toHaveCSS('opacity', '1');
    const distance = () => body(page).evaluate(el => {
      const box = el.getBoundingClientRect();
      const line = getSelection()!.getRangeAt(0).getBoundingClientRect();
      return Math.abs(line.top + line.height / 2 - box.top - box.height / 2);
    });
    await expect.poll(distance).toBeLessThan(3);
    await capture(page, label + '-centered', true);
    await page.keyboard.press('Control+s');
    await expect(page.locator('.notes-status')).toContainText('本机副本');
    await title(page).focus();
    await expect(body(page).locator('h2').nth(10)).toHaveCSS('opacity', '1');
    await visit(page, mode);
    await writing(page).click();
    await expect(focus).toBeChecked();
    await expect(typewriter).toBeChecked();
    await focus.click();
    await typewriter.click();
    await page.keyboard.press('Escape');
    await expect(body(page)).toContainText('微风吹动书页。');
  });
}

if (process.env.NOTES_WEBKIT) test('iPhone WebKit opens the reading panels and jumps by touch', async () => {
  const browser = await webkit.launch();
  try {
    const page = await browser.newPage({ ...devices['iPhone 13'], locale: 'zh-CN', deviceScaleFactor: 1 });
    await readSample(page, 'phone', 'reading-webkit');
  } finally { await browser.close(); }
});

async function checkSelectedCode(page: Page, label: string) {
  const editor = frame(page);
  const dialog = editor.getByRole('dialog', { name: '字数统计' });
  await editor.getByRole('button', { name: '查找', exact: true }).tap();
  await expect(editor.locator('#note-find output')).toHaveText('1 / 2');
  await editor.getByRole('searchbox').press('Escape');
  await expect(stats(page).locator('bdi')).toHaveText('1 / 170');
  await expect(editor.locator('.vditor-tip--show')).toHaveCount(0);
  expect(await body(page).evaluate(() => getSelection()?.toString())).toBe('stops');
  await capture(page, label + '-selection', true);
  await stats(page).tap();
  await expect(dialog.locator('tbody td')).toHaveText(['1', '170', '5', '365', '1', '31', '1 分钟', '1 分钟']);
  await expect(editor.locator('#note-current-section')).toHaveText('路上随想');
  await capture(page, label + '-selected-stats', true);
  await dialog.getByRole('button', { name: '关闭' }).tap();
}

// Follow the same touch sequence and network conditions as notes-android-reading.mjs.
for (const dark of [false, true]) for (const size of [14, 18]) {
  const label = 'phone-reading-' + (dark ? 'dark-' : 'light-') + size;
  test(label + ' matches the Android reading and case-sensitive search flow', async ({ page }) => {
    const copies = await recordCodeCopies(page);
    const offline = dark || size === 18;
    const verify = await readNote(page, { mode: 'phone', size, dark, offline });
    const editor = frame(page);
    await expect(stats(page).locator('bdi')).toHaveText('170');
    await capture(page, label + '-sample', true);
    await outline(page).tap();
    await expect(list(page).getByRole('button')).toHaveCount(5);
    await capture(page, label + '-fit', true);
    await list(page).getByRole('button', { name: '返程' }).tap();
    await expect(outline(page).locator('bdi')).toHaveText('返程');
    await capture(page, label + '-jump', true);
    await stats(page).tap();
    const dialog = editor.getByRole('dialog', { name: '字数统计' });
    await expect(dialog.locator('td:visible')).toHaveText(['170', '365', '31', '1 分钟']);
    await capture(page, label + '-stats', true);
    await dialog.getByRole('button', { name: '关闭' }).tap();
    await writing(page).tap();
    const modes = editor.getByRole('dialog', { name: '写作模式' });
    await expect(modes.getByRole('switch')).toHaveCount(2);
    for (const option of await modes.getByRole('switch').all()) {
      if (size === 14) await option.tap();
      await expect(option).toBeChecked({ checked: size === 14 });
    }
    await capture(page, label + '-modes', true);
    await modes.getByRole('button', { name: '关闭' }).tap();
    await editor.getByRole('button', { name: '查找', exact: true }).tap();
    await editor.getByRole('searchbox').fill('STOPS');
    const counter = editor.locator('#note-find output');
    const exact = editor.getByRole('button', { name: '区分大小写' });
    await expect(counter).toHaveText('1 / 2');
    await exact.tap();
    await expect(counter).toHaveText('0 / 0');
    await exact.tap();
    await editor.getByRole('button', { name: '下一个', exact: true }).tap();
    await expect(counter).toHaveText('2 / 2');
    await capture(page, label + '-find', true);
    await editor.getByRole('dialog', { name: '查找' }).getByRole('button', { name: '关闭' }).tap();
    await editor.getByRole('button', { name: '复制代码' }).tap();
    await expect(editor.locator('.vditor-tip__content')).toHaveText('已复制');
    await capture(page, label + '-copied', true);
    expect(await copies()).toEqual([walk.split('```js\n')[1].split('\n```')[0]]);
    await expect(stats(page).locator('bdi')).toHaveText('170');
    await checkSelectedCode(page, label);
    verify();
  });
}

for (const mode of ['local', 'remote', 'web', 'phone'] as const) {
  for (const dark of [false, true]) for (const size of [14, 18]) {
    const label = 'outline-' + mode + (dark ? '-dark-' : '-light-') + size;
    test(label + ' fits small outlines and scrolls to the final heading', async ({ page }) => {
      const phone = mode === 'phone';
      const width = !phone && size === 18 ? 994 : undefined;
      await readNote(page, { mode, dark, size, width });
      const control = outline(page);
      await control.click();
      const panel = list(page).locator('..');
      const track = (view: Locator) => view.evaluate(el => getComputedStyle(el, '::-webkit-scrollbar').width);
      await expect.poll(() => track(body(page))).toBe('8px');
      expect(await panel.evaluate(el => el.scrollHeight <= el.clientHeight)).toBe(true);
      await capture(page, label + '-fit', true);
      await panel.getByRole('button', { name: '关闭' }).click();
      await switchMode(page, 'sv', phone);
      await source(page).fill(chapters(36));
      await source(page).press('Control+Home');
      await switchMode(page, 'ir', phone);
      await control.click();
      await expect(list(page).getByRole('button')).toHaveCount(36);
      expect(await panel.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true);
      expect(await track(panel)).toBe('8px');
      expect(await panel.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
      if (phone) await swipeToEnd(page, panel);
      else {
        await panel.hover();
        await page.mouse.wheel(0, 5000);
      }
      const last = list(page).getByRole('button').last();
      await expect(last).toBeInViewport({ ratio: .95 });
      await capture(page, label + '-end', true);
      if (phone) await last.tap();
      else await last.click();
      await expect(body(page).locator('h2').last()).toBeInViewport();
      await expect(control.locator('bdi')).toContainText('第 36 站');
    });
  }
}
