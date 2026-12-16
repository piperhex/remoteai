import { devices, expect, test, webkit, type Locator, type Page } from '@playwright/test';
import { body, capture, create, Directory, frame, marker, startNotes, switchMode, title, visit,
  type Mode } from './notes-support';

test.use({ hasTouch: true });

const picker = (page: Page) => frame(page).getByRole('dialog', { name: '插入表格' });
const table = (page: Page) => frame(page).locator('.vditor-reset:visible table');
const menu = (page: Page) => frame(page).getByRole('menu', { name: '表格操作' });
const source = (page: Page) => frame(page).locator('.vditor-sv');
const tool = (page: Page, action: string) => frame(page).locator('.vditor-toolbar [data-type=' + action + ']');
const actions = ['above', 'below', 'before', 'after', 'up', 'down', 'left', 'right',
  'deleteColumn', 'copy', 'format', 'remove'];

async function setup(page: Page, mode: Mode, dark = false, size = 14) {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    if (window !== window.top) return;
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: async (text: string) => { Reflect.set(window, 'tableCopy', text); } },
    });
  });
  await startNotes(page, { mode, dark, size, cloud: new Directory() });
  await visit(page, mode);
  await create(page);
  return errors;
}

async function openPicker(page: Page, phone = false) {
  const button = tool(page, 'table');
  await expect(button).toHaveAttribute('aria-label', /Ctrl\+T/);
  if (phone) {
    await tool(page, 'more').tap();
    await button.tap();
  } else await button.click();
  await expect(picker(page)).toBeVisible();
  expect(await picker(page).evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await expect(picker(page).getByRole('button', { name: '5 × 8' })).toBeInViewport({ ratio: .99 });
  const anchor = await tool(page, phone ? 'more' : 'table').boundingBox();
  const box = (await picker(page).boundingBox())!;
  expect(box.y - anchor!.y - anchor!.height).toBeCloseTo(6, 0);
  expect(box.x).toBeLessThanOrEqual(anchor!.x + 1);
  expect(box.x + box.width).toBeGreaterThan(anchor!.x);
}

async function selectSize(page: Page, rows: number, columns: number) {
  const popup = picker(page);
  await popup.locator('[name=rows]').fill(String(rows));
  await popup.locator('[name=columns]').fill(String(columns));
  await popup.getByRole('button', { name: '插入', exact: true }).click();
  await expect(popup).toBeHidden();
  await expect(table(page).locator('tr')).toHaveCount(rows);
  await expect(table(page).locator('th')).toHaveCount(columns);
}

async function command(page: Page, cell: Locator, name: string) {
  await cell.click({ button: 'right' });
  await menu(page).locator('[data-action=' + name + ']').click({ timeout: 5000 });
  await expect(menu(page)).toBeHidden();
}

async function checkCopy(page: Page, cell: Locator) {
  await command(page, cell, 'copy');
  await expect.poll(() => page.evaluate(() => Reflect.get(window, 'tableCopy'))).toMatch(/^\|.*col1.*col2.*\|\n/);
  expect(await page.evaluate(() => Reflect.get(window, 'tableCopy'))).not.toContain(marker);
}

test('the first table in an empty note accepts immediate typing and survives reopening', async ({ page }) => {
  await startNotes(page, { mode: 'web', cloud: new Directory() });
  await visit(page, 'web');
  await page.locator('.notes-add').click();
  await title(page).fill('购物清单');
  await expect(body(page)).toBeVisible();
  await openPicker(page);
  const tile = (await picker(page).getByRole('button', { name: '4 × 5' }).boundingBox())!;
  const editor = (await page.locator('.notes-editor').boundingBox())!;
  await page.mouse.click(editor.x + 3, editor.y + 3);
  await expect(picker(page)).toBeHidden();
  await expect(table(page)).toHaveCount(0);
  // A stationary pointer over the future picker must not change the keyboard's default dimensions.
  await page.mouse.move(tile.x + tile.width / 2, tile.y + tile.height / 2);
  await body(page).press('Control+t');
  await expect(picker(page)).toBeVisible();
  await expect(picker(page).locator('[name=rows]')).toHaveValue('3');
  await expect(picker(page).locator('[name=columns]')).toHaveValue('3');
  await page.keyboard.press('Enter');
  await expect(table(page).locator('tr')).toHaveCount(3);
  await page.keyboard.insertText('清单');
  await expect(table(page).locator('th').first()).toHaveText('清单');
  await page.keyboard.press('Control+Enter');
  await page.keyboard.insertText('茶叶');
  await expect(table(page).locator('td').first()).toHaveText('茶叶');
  await page.keyboard.press('Control+s');
  await expect(page.locator('.notes-status')).toContainText('本机副本');
  await page.reload();
  await visit(page, 'web');
  await expect(table(page).locator('th')).toHaveText(['清单', 'col2', 'col3']);
  await expect(table(page).locator('tr')).toHaveCount(4);
  await expect(table(page).locator('td').first()).toHaveText('茶叶');
});

test('table picker validates sizes, restores the caret and supports undo', async ({ page }) => {
  const errors = await setup(page, 'local');
  await body(page).press('End');
  await page.keyboard.press('ArrowLeft');
  const caret = () => body(page).evaluate(() => {
    const selection = window.getSelection()!;
    return selection.focusNode?.textContent?.slice(0, selection.focusOffset);
  });
  expect(await caret()).toBe(marker.slice(0, -1));
  await body(page).press('Control+t');
  await expect(picker(page).locator('[name=rows]')).toHaveValue('3');
  await expect(picker(page).locator('[name=columns]')).toHaveValue('3');
  await picker(page).locator('[name=rows]').fill('0');
  await expect(picker(page).getByRole('alert')).toBeVisible();
  await expect(picker(page).getByRole('button', { name: '插入' })).toBeDisabled();
  await picker(page).locator('[name=rows]').fill('3334');
  await page.keyboard.press('Enter');
  await expect(picker(page)).toBeVisible();
  await picker(page).locator('[name=rows]').fill('1.5');
  await expect(picker(page).getByRole('button', { name: '插入' })).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(table(page)).toHaveCount(0);
  await expect.poll(caret).toBe(marker.slice(0, -1));
  await openPicker(page);
  await capture(page, 'table-local-light-picker');
  await picker(page).locator('[name=rows]').fill('12');
  await picker(page).getByRole('button', { name: '2 × 7' }).hover();
  await expect(picker(page).locator('[name=rows]')).toHaveValue('2');
  await expect(picker(page).locator('[name=columns]')).toHaveValue('7');
  await picker(page).locator('h2').hover();
  await expect(picker(page).locator('[name=rows]')).toHaveValue('12');
  await expect(picker(page).locator('[name=columns]')).toHaveValue('3');
  await selectSize(page, 4, 2);
  await expect(body(page).locator('p')).toHaveText([marker.slice(0, -1), marker.slice(-1)]);
  await expect(table(page).locator('th')).toHaveText(['col1', 'col2']);
  await capture(page, 'table-local-light-inserted');
  await page.keyboard.press('Control+z');
  await expect(table(page)).toHaveCount(0);
  await expect(body(page)).toHaveText(marker);
  await tool(page, 'redo').click();
  await expect(table(page).locator('tr')).toHaveCount(4);
  await checkCopy(page, table(page).locator('td').first());
  expect(errors).toEqual([]);
});

test('a custom table shortcut works in the editor and title after reopening', async ({ page }) => {
  const errors = await setup(page, 'local');
  await tool(page, 'edit-mode').click();
  await frame(page).getByRole('button', { name: '自定义快捷键' }).click();
  const binding = frame(page).locator('.note-shortcuts [data-action=table]');
  await binding.click();
  await binding.press('Control+Shift+KeyT');
  await expect(binding.locator('kbd')).toHaveText('Ctrl+Shift+T');
  await capture(page, 'table-local-light-shortcut');
  await frame(page).getByRole('button', { name: '保存', exact: true }).click();
  await expect(tool(page, 'table')).toHaveAttribute('aria-keyshortcuts', 'Control+Shift+T');
  await page.reload();
  await visit(page, 'local');
  await expect(tool(page, 'table')).toHaveAttribute('aria-keyshortcuts', 'Control+Shift+T');
  for (const field of [title(page), body(page)]) {
    await field.press('Control+t');
    await expect(picker(page)).toBeHidden();
    await field.press('Control+Shift+KeyT');
    await expect(picker(page)).toBeVisible();
    await picker(page).getByRole('button', { name: '取消' }).click();
  }
  await expect(table(page)).toHaveCount(0);
  expect(errors).toEqual([]);
});

async function exerciseCells(page: Page, host: Mode, label: string) {
  const phone = host === 'phone';
  const errors = await setup(page, host, host === 'remote' || label === 'phone', host === 'remote' ? 18 : 14);
  await openPicker(page, phone);
  await capture(page, 'table-' + label + '-picker');
  const tile = picker(page).getByRole('button', { name: '3 × 3' });
  if (phone) await tile.tap();
  else await tile.click();
  const target = table(page);
  const header = target.locator('th');
  await expect(header).toHaveText(['col1', 'col2', 'col3']);
  await header.nth(1).click({ button: 'right' });
  await expect(menu(page)).toBeVisible();
  const items = menu(page).getByRole('menuitem');
  expect(await items.evaluateAll(elements => elements.map(item => item.dataset.action))).toEqual(actions);
  await expect(menu(page).locator('[data-action=up]')).toBeDisabled();
  await expect(menu(page).locator('kbd')).toHaveText(['Ctrl+Enter', 'Alt+↑', 'Alt+↓', 'Alt+←', 'Alt+→']);
  await capture(page, 'table-' + label + '-header-menu');
  await menu(page).locator('[data-action=before]').click();
  await expect(header).toHaveText(['col1', '', 'col2', 'col3']);
  await command(page, header.nth(1), 'deleteColumn');
  await command(page, header.first(), 'right');
  await expect(header).toHaveText(['col2', 'col1', 'col3']);
  await page.keyboard.press('Alt+ArrowLeft');
  await expect(header).toHaveText(['col1', 'col2', 'col3']);
  await page.keyboard.press('Control+Enter');
  await expect(target.locator('tr')).toHaveCount(4);
  await page.keyboard.insertText('上海');
  await expect(target.locator('td').first()).toHaveText('上海');
  await page.keyboard.press('Alt+ArrowDown');
  await expect(target.locator('tr').nth(2)).toHaveText('上海');
  await command(page, target.locator('td').first(), 'deleteRow');
  await expect(target.locator('tr').nth(1)).toHaveText('上海');
  await command(page, header.first(), 'above');
  await expect(header).toHaveText(['', '', '']);
  await expect(target.locator('tr').nth(1)).toContainText('col1');
  await command(page, header.first(), 'down');
  await expect(header).toHaveText(['col1', 'col2', 'col3']);
  await capture(page, 'table-' + label + '-moved');
  await command(page, header.first(), 'remove');
  await expect(target).toHaveCount(0);
  await tool(page, 'undo').click();
  await expect(target.locator('td').filter({ hasText: '上海' })).toHaveCount(1);
  expect(errors).toEqual([]);
}

for (const host of ['local', 'remote', 'web', 'phone'] as const) {
  test(host + ' edits rows and columns with menu actions and shortcuts', async ({ page }) => {
    const width = host === 'phone' ? 393 : host === 'remote' ? 994 : 1440;
    await page.setViewportSize({ width, height: host === 'phone' ? 844 : 850 });
    await exerciseCells(page, host, host);
  });
}

if (process.env.NOTES_WEBKIT) test('iPhone WebKit inserts tables from the More menu', async () => {
  const browser = await webkit.launch();
  try {
    const page = await browser.newPage({ ...devices['iPhone 13'], locale: 'zh-CN', deviceScaleFactor: 1 });
    const errors = await setup(page, 'phone');
    await openPicker(page, true);
    await capture(page, 'table-webkit-light-picker');
    await selectSize(page, 3, 3);
    await command(page, table(page).locator('th').first(), 'below');
    await expect(table(page).locator('tr')).toHaveCount(4);
    expect(errors).toEqual([]);
  } finally { await browser.close(); }
});

const cost = '|项目|预算|\n|:--|--:|\n|**门票**|30 \\| 50|\n|早餐|15|';
const prefix = '行程安排  \n\n~~~md\n' + cost + '\n~~~\n\n' + cost + '\n\n';
const suffix = '\n\n原文结尾\n';

async function selectSource(page: Page, needle: string) {
  await source(page).evaluate((node, input) => {
    if (!(node instanceof HTMLTextAreaElement)) throw Error('Missing source');
    node.focus();
    const index = node.value.lastIndexOf(input);
    if (index < 0) throw Error('Missing cell ' + input);
    node.setSelectionRange(index + 1, index + 1);
  }, needle);
}

test('split preview edits only the selected table and keeps the Markdown outside it intact', async ({ page }) => {
  const errors = await setup(page, 'web');
  await switchMode(page, 'sv');
  await source(page).fill(prefix + cost + suffix);
  await expect(table(page)).toHaveCount(2);
  const second = table(page).last();
  const cell = second.locator('strong');
  await command(page, cell, 'copy');
  await expect.poll(() => page.evaluate(() => Reflect.get(window, 'tableCopy'))).toBe(cost + '\n');
  await command(page, cell, 'format');
  await expect(source(page)).not.toHaveValue(prefix + cost + suffix);
  const formatted = await source(page).inputValue();
  expect(formatted.startsWith(prefix + '| 项目')).toBe(true);
  expect(formatted).toContain('**门票**');
  expect(formatted.endsWith(suffix)).toBe(true);
  await expect(frame(page).locator('.vditor-tip--show')).toContainText('表格源码已格式化');
  await expect(frame(page).locator('.vditor-tip--show')).toBeHidden();
  await cell.click({ button: 'right' });
  await expect(menu(page).locator('[data-action=deleteRow]')).toBeVisible();
  await capture(page, 'table-web-light-split-menu');
  await menu(page).locator('[data-action=right]').click();
  await expect(second.locator('th')).toHaveText(['预算', '项目']);
  await expect(second.locator('th').first()).toHaveAttribute('align', 'right');
  await expect(second.locator('td').first()).toHaveText('30 | 50');
  await selectSource(page, '早餐');
  await page.keyboard.press('Alt+ArrowUp');
  await expect(second.locator('tr').nth(1)).toContainText('早餐');
  await page.keyboard.press('Control+Enter');
  await expect(second.locator('tr')).toHaveCount(4);
  await page.keyboard.press('Control+z');
  await expect(second.locator('tr')).toHaveCount(3);
  await expect(second.locator('tr').nth(1)).toContainText('早餐');
  await capture(page, 'table-web-light-split-updated');
  await command(page, second.locator('td').first(), 'remove');
  await expect(table(page)).toHaveCount(1);
  await expect(source(page)).toHaveValue(prefix + suffix);
  expect(errors).toEqual([]);
});

for (const mode of ['ir', 'wysiwyg', 'sv'] as const) {
  test(mode + ' inserts at the caret, retains surrounding text, alignment and inline formatting', async ({ page }) => {
    const errors = await setup(page, 'local', mode === 'wysiwyg');
    await switchMode(page, 'sv');
    await source(page).fill('出发前\n\n' + cost + '\n\n到达后\n');
    await expect(table(page)).toHaveCount(1);
    if (mode !== 'sv') await switchMode(page, mode);
    const header = table(page).locator('th');
    await command(page, header.last(), 'left');
    await expect(header).toHaveText(['预算', '项目']);
    await expect(header.first()).toHaveAttribute('align', 'right');
    await expect(table(page).locator('strong')).toHaveText('门票');
    const escaped = table(page).locator('td').first();
    await expect(escaped).toHaveText(mode === 'sv' ? '30 | 50' : '30 \\| 50');
    if (mode === 'ir') await expect(escaped.locator('.vditor-ir__marker')).toBeHidden();
    await command(page, table(page).locator('strong'), 'after');
    await expect(header).toHaveText(['预算', '项目', '']);
    await capture(page, 'table-local-' + mode + '-preserved');
    if (mode === 'sv') await selectSource(page, '到达后');
    else await frame(page).locator('.vditor-reset:visible p').last().click();
    await page.keyboard.press('End');
    await page.keyboard.press('Control+t');
    await expect(picker(page)).toBeVisible();
    await picker(page).locator('[name=columns]').fill('4');
    await page.keyboard.press('Enter');
    await expect(table(page)).toHaveCount(2);
    await expect(table(page).last().locator('th')).toHaveText(['col1', 'col2', 'col3', 'col4']);
    if (mode !== 'sv') await switchMode(page, 'sv');
    const md = await source(page).inputValue();
    for (const text of ['出发前', '**门票**', '30 \\| 50', '到达后', 'col4']) expect(md).toContain(text);
    expect(md.indexOf('到达后')).toBeLessThan(md.indexOf('col4'));
    expect(errors).toEqual([]);
  });
}

async function longPressCell(page: Page, cell: Locator) {
  const { x, y, width, height } = (await cell.boundingBox())!;
  const session = await page.context().newCDPSession(page);
  try {
    await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [
      { x: x + width / 2, y: y + height / 2 },
    ] });
    await expect(menu(page)).toBeVisible();
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  } finally { await session.detach(); }
}

async function scrollMenu(page: Page, panel: Locator, touch: boolean) {
  if (!touch) {
    await panel.hover();
    return page.mouse.wheel(0, 1800);
  }
  const { x, y, width, height } = (await panel.boundingBox())!;
  const session = await page.context().newCDPSession(page);
  const point = (offset: number) => [{ x: x + width / 2, y: y + offset }];
  try {
    for (let i = 0; i < 3; i++) {
      await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: point(height - 16) });
      for (let dy = height - 36; dy > 16; dy -= 20) {
        await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: point(dy) });
      }
      await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    }
  } finally { await session.detach(); }
}

async function checkTableMenu(page: Page, host: Mode, dark: boolean, size: number) {
  const phone = host === 'phone';
  const width = phone ? 393 : 994;
  const label = 'table-' + host + (dark ? '-dark-' : '-light-') + size;
  await page.setViewportSize({ width, height: 930 });
  const errors = await setup(page, host, dark, size);
  await openPicker(page, phone);
  await picker(page).getByRole('button', { name: '4 × 5' }).hover();
  await expect(picker(page).locator('.selected')).toHaveCount(20);
  await capture(page, label + '-grid');
  await picker(page).getByRole('button', { name: '4 × 5' }).click();
  const cell = table(page).locator('tr').nth(2).locator('td').nth(2);
  await cell.click({ button: 'right' });
  const panel = frame(page).getByRole('dialog', { name: '表格操作' });
  await expect(panel).toBeVisible();
  const items = menu(page).getByRole('menuitem');
  const mouse = await items.allTextContents();
  expect(mouse).toHaveLength(13);
  expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight)).toBe(true);
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
  await longPressCell(page, cell);
  await expect(items).toHaveText(mouse);
  await capture(page, label + '-long-press');
  await page.setViewportSize({ width, height: 440 });
  await expect.poll(() => panel.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true);
  expect(await panel.evaluate(el => getComputedStyle(el, '::-webkit-scrollbar').width)).toBe('8px');
  await scrollMenu(page, panel, phone);
  await expect(items.last()).toBeInViewport({ ratio: .99 });
  await capture(page, label + '-menu-end');
  await menu(page).locator('[data-action=deleteRow]').click();
  await expect(table(page).locator('tr')).toHaveCount(3);
  expect(errors).toEqual([]);
}

for (const host of ['local', 'remote', 'web', 'phone'] as const) {
  for (const dark of [false, true]) for (const size of [14, 18]) {
    test([host, 'table touch menu and scrolling', dark ? 'dark' : 'light', size].join(' '), async ({ page }) => {
      await checkTableMenu(page, host, dark, size);
    });
  }
}

test('the native scroll indicator clears when the menu is replaced with a shorter picker', async ({ page }) => {
  await page.setViewportSize({ width: 393, height: 720 });
  // Run the embedded editor's native branch with the browser test host carrying the WebView messages.
  await page.addInitScript(() => {
    if (window === window.top) return;
    Reflect.set(window, 'ReactNativeWebView', {
      postMessage: (data: string) => window.parent.postMessage(JSON.parse(data), '*'),
    });
    window.addEventListener('message', event => {
      if (event.source === window.parent && event.data?.type === 'render') {
        Reflect.get(window, 'receiveNote')?.(event.data);
      }
    });
  });
  const errors = await setup(page, 'phone', true, 18);
  await openPicker(page, true);
  await picker(page).getByRole('button', { name: '3 × 3' }).tap();
  const panel = frame(page).locator('dialog[data-native-scroll][open]');
  const height = () => panel.evaluate(el => parseFloat(getComputedStyle(el, '::after').height));
  for (const scroll of [false, true]) {
    await longPressCell(page, table(page).locator('td').first());
    await expect.poll(height).toBeGreaterThan(0);
    if (scroll) await scrollMenu(page, panel, true);
    await page.keyboard.press('Escape');
    await openPicker(page, true);
    await expect.poll(height).toBe(0);
    expect(await panel.evaluate(el => el.scrollHeight <= el.clientHeight)).toBe(true);
    await page.keyboard.press('Escape');
  }
  expect(errors).toEqual([]);
});

test('table controls switch languages offline without replacing the note', async ({ page }) => {
  const storage = await startNotes(page, { mode: 'web', cloud: new Directory() });
  await visit(page, 'web');
  await create(page);
  storage.offline = true;
  await body(page).press('Control+t');
  await selectSize(page, 3, 3);
  const locales = [
    ['en', 'Insert table', 'Copy table', 'Resize table', 'Highlight'],
    ['ja', '表を挿入', '表をコピー', '表のサイズを変更', 'ハイライト'],
    ['ru', 'Вставить таблицу', 'Скопировать таблицу', 'Изменить размер таблицы', 'Выделить цветом'],
    ['zh', '插入表格', '复制表格', '调整表格', '高亮'],
  ];
  for (const [language, insert, copy, resize, highlight] of locales) {
    await page.evaluate(value => {
      const key = 'codex-switch.web.language.v1';
      localStorage.setItem(key, value);
      window.dispatchEvent(new StorageEvent('storage', { key, newValue: value }));
    }, language);
    const button = tool(page, 'table');
    await expect(button).toHaveAttribute('aria-label', insert + ' <Ctrl+T>', { timeout: 15000 });
    await expect(tool(page, 'highlight')).toHaveAttribute('aria-label', highlight);
    await table(page).locator('th').first().click();
    await expect(frame(page).getByRole('toolbar').getByRole('button', { name: resize })).toBeVisible();
    await button.click();
    const panel = frame(page).getByRole('dialog', { name: insert });
    await expect(panel).toBeVisible();
    expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await capture(page, 'table-web-' + language + '-locale-picker');
    await page.keyboard.press('Escape');
    await table(page).locator('th').first().click({ button: 'right' });
    const menu = frame(page).getByRole('menu');
    await expect(menu.getByRole('menuitem', { name: copy })).toBeVisible();
    await expect(menu).not.toContainText('client.notes');
    expect(await menu.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await capture(page, 'table-web-' + language + '-locale-menu');
    await page.keyboard.press('Escape');
    await expect(body(page)).toContainText(marker);
  }
});

test('keyboard menu works with a header-only table and a second insertion stays separate', async ({ page }) => {
  const errors = await setup(page, 'web');
  await body(page).press('Control+t');
  await selectSize(page, 1, 1);
  await page.keyboard.press('Shift+F10');
  await expect(menu(page).getByRole('menuitem')).toHaveCount(12);
  for (const action of ['up', 'down', 'left', 'right', 'deleteColumn']) {
    await expect(menu(page).locator('[data-action=' + action + ']')).toBeDisabled();
  }
  await page.keyboard.press('End');
  await expect(menu(page).locator('[data-action=remove]')).toBeFocused();
  await page.keyboard.press('Escape');
  await table(page).locator('th').click();
  await page.keyboard.press('ArrowDown');
  await switchMode(page, 'sv');
  await selectSource(page, 'col1');
  await page.keyboard.press('Control+t');
  await picker(page).getByRole('button', { name: '2 × 2' }).click();
  await expect(table(page)).toHaveCount(2);
  await expect(table(page).first().locator('th')).toHaveCount(1);
  await expect(table(page).last().locator('th')).toHaveCount(2);
  await page.keyboard.press('Control+z');
  await expect(table(page)).toHaveCount(1);
  expect(errors).toEqual([]);
});
