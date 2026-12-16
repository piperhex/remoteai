import { devices, expect, test, webkit, type Locator, type Page } from '@playwright/test';
import {
  body, capture, create, Directory, frame, pasteMarkdown, startNotes, switchMode, sync, title, visit, type Mode,
} from './notes-support';

test.use({ hasTouch: true });
const toolbar = (page: Page) => frame(page).getByRole('toolbar', { name: '表格操作' });
const tables = (page: Page) => frame(page).locator('.vditor-reset:visible table');
const source = (page: Page) => frame(page).locator('.vditor-sv');
const resize = (page: Page) => frame(page).getByRole('dialog', { name: '调整表格' });
const menu = (page: Page) => frame(page).getByRole('menu', { name: '表格操作' });
const actions = ['调整表格', '左对齐', '居中', '右对齐', '更多', '删除表格'];
const itinerary = [
  '周六上午在==南门==集合，沿湖步行。', '', '| 时间 | 地点 | 预算 |', '| --- | --- | ---: |',
  '| 09:00 | **湖畔咖啡馆** | 36 |', '| 10:30 | 栈桥 | 0 |', '| 12:00 | 河畔餐厅 | 88 |', '', '记得带上相机和水。',
].join('\n');

async function setup(page: Page, mode: Mode, dark: boolean, size = 14) {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await startNotes(page, { mode, dark, size, cloud: new Directory() });
  await visit(page, mode);
  await create(page);
  await pasteMarkdown(page, itinerary);
  await expect(tables(page).locator('strong')).toHaveText('湖畔咖啡馆');
  return errors;
}

async function tap(target: Locator, phone: boolean) {
  if (phone) await target.tap();
  else await target.click();
}

async function expectBar(page: Page) {
  const bar = toolbar(page);
  await expect(bar).toBeVisible();
  const labels = await bar.getByRole('button').evaluateAll(items => items.map(item => item.getAttribute('aria-label')));
  expect(labels).toEqual(actions);
  const rect = (await bar.boundingBox())!;
  const table = (await tables(page).boundingBox())!;
  expect(rect.x).toBeCloseTo(table.x, 0);
  expect(rect.width).toBeCloseTo(table.width, 0);
  expect(Math.abs(rect.y + rect.height - table.y)).toBeLessThan(1);
  await expect(frame(page).locator('.vditor-panel:visible [data-type=insertColumn]')).toHaveCount(0);
}

async function expectSameMenu(page: Page, cell: Locator, phone: boolean, label: string) {
  const read = () => menu(page).getByRole('menuitem').evaluateAll(items =>
    items.map(item => [item.dataset.action, item.textContent, item.hasAttribute('disabled')]));
  await tap(toolbar(page).getByRole('button', { name: '更多' }), phone);
  await expect(menu(page)).toBeVisible();
  const fromButton = await read();
  expect(fromButton).toHaveLength(13);
  await capture(page, label + '-more');
  await page.keyboard.press('Escape');
  await cell.click({ button: 'right' });
  await expect(menu(page)).toBeVisible();
  expect(await read()).toEqual(fromButton);
  await page.keyboard.press('Escape');
}

async function resizeTable(page: Page, phone: boolean, label: string) {
  const button = toolbar(page).getByRole('button', { name: '调整表格' });
  await tap(button, phone);
  const panel = resize(page);
  await expect(panel.locator('h2 span')).toHaveText('3 × 4');
  await expect(panel.locator('.selected')).toHaveCount(12);
  expect(await panel.evaluate(e => e.scrollWidth <= e.clientWidth)).toBe(true);
  const labelLines = await panel.locator('label span').evaluateAll(labels => labels.map(label =>
    Math.round(label.getBoundingClientRect().height / parseFloat(getComputedStyle(label).lineHeight))));
  expect(labelLines).toEqual([1, 1]);
  await capture(page, label + '-resize');
  await tap(panel.getByRole('button', { name: '4 × 5' }), phone);
  await expect(tables(page).locator('tr')).toHaveCount(5);
  await expect(tables(page).locator('th')).toHaveCount(4);
  await expect(tables(page).locator('strong')).toHaveText('湖畔咖啡馆');
  await expect(tables(page).locator('tr:last-child td').nth(1)).toHaveAttribute('align', 'center');
  await tap(button, phone);
  await tap(panel.getByRole('button', { name: '2 × 2' }), phone);
  await expect(panel.getByRole('alert')).toContainText('删除');
  await expect(tables(page).locator('th')).toHaveCount(4);
  await capture(page, label + '-shrink');
  await tap(panel.getByRole('button', { name: '取消' }), phone);
  await expect(tables(page)).toContainText('河畔餐厅');
}

async function toolbarFlow(page: Page, mode: Mode, label: string) {
  const phone = mode === 'phone';
  const dark = mode === 'remote' || label.includes('dark');
  const errors = await setup(page, mode, dark, dark ? 18 : 14);
  if (mode === 'remote') await switchMode(page, 'wysiwyg');
  const item = tables(page).locator('td').nth(4);
  await tap(item, phone);
  await expectBar(page);
  const align = toolbar(page).getByRole('button', { name: '居中' });
  await tap(align, phone);
  await expect(align).toHaveAttribute('aria-pressed', 'true');
  for (const cell of await tables(page).locator('tr > :nth-child(2)').all()) {
    await expect(cell).toHaveAttribute('align', 'center');
    await expect(cell).toHaveCSS('text-align', /center/);
  }
  await expect(tables(page).locator('th').last()).toHaveAttribute('align', 'right');
  await expect(tables(page).locator('th').first()).not.toHaveAttribute('align');
  await capture(page, label + '-selected');
  await expectSameMenu(page, item, phone, label);
  await tap(item, phone);
  await resizeTable(page, phone, label);
  await tap(toolbar(page).getByRole('button', { name: '删除表格' }), phone);
  await expect(tables(page)).toHaveCount(0);
  await expect(toolbar(page)).toBeHidden();
  await tap(frame(page).locator('.vditor-toolbar [data-type=undo]'), phone);
  await expect(tables(page).locator('tr')).toHaveCount(5);
  await tap(frame(page).locator('.vditor-reset:visible p').last(), phone);
  await expect(toolbar(page)).toBeHidden();
  await capture(page, label + '-outside');
  expect(errors).toEqual([]);
}

for (const mode of ['local', 'remote', 'web', 'phone'] as const) {
  test(mode + ' shows cell tools, resizes, reuses the context menu and undoes deletion', async ({ page }) => {
    const width = mode === 'phone' ? 393 : mode === 'remote' ? 994 : 1440;
    await page.setViewportSize({ width, height: mode === 'phone' ? 844 : 900 });
    await toolbarFlow(page, mode, 'toolbar-' + mode);
  });
}

if (process.env.NOTES_WEBKIT) test('WebKit phone toolbar supports tapping and cancelling resize', async () => {
  const browser = await webkit.launch();
  try {
    const page = await browser.newPage({ ...devices['iPhone 13'], locale: 'zh-CN', deviceScaleFactor: 1 });
    await toolbarFlow(page, 'phone', 'toolbar-webkit-dark');
  } finally { await browser.close(); }
});

const short = '| sf |   |   |\n| --- | --- | --- |\n|   |   |   |\n|   |   |   |\n|   |   |   |';
const longRight = /\|       sf \|      \|      \|\n\| -------: \| ---- \| ---- \|\n\| asfaasfa /;
const prefix = '示例\n\n~~~md\n' + short + '\n~~~\n\n';
const suffix = '\n\n表格结束\n';
const padded = (header: string, marker: string) =>
  prefix + '| ' + header + ' |      |      |\n| ' + marker + ' | ---- | ---- |' + '\n|      |      |      |'.repeat(3)
    + suffix;

test('split view writes all three delimiters, pads short columns and preserves fenced examples', async ({ page }) => {
  const errors = await setup(page, 'web', false);
  await switchMode(page, 'sv');
  await source(page).fill(prefix + short + suffix);
  const cell = tables(page).locator('td').first();
  await expect(tables(page).locator('th').first()).toHaveText('sf');
  for (const [action, align, header, marker] of [
    ['左对齐', 'left', 'sf  ', ':---'], ['居中', 'center', ' sf ', ':--:'], ['右对齐', 'right', '  sf', '---:'],
  ]) {
    await cell.click();
    await toolbar(page).getByRole('button', { name: action }).click();
    await expect(source(page)).toHaveValue(padded(header, marker));
    await expect(cell).toHaveAttribute('align', align);
    await expect(toolbar(page).getByRole('button', { name: action })).toHaveAttribute('aria-pressed', 'true');
    await capture(page, 'toolbar-web-split-' + align);
  }
  await switchMode(page, 'ir');
  await cell.click();
  await page.keyboard.insertText('asfaasfa');
  await expect(cell).toHaveText('asfaasfa');
  await switchMode(page, 'sv');
  await expect(source(page)).toHaveValue(longRight);
  await expect(source(page)).toHaveValue(new RegExp('~~~md\\n' + short.replaceAll('|', '\\|') + '\\n~~~'));
  await capture(page, 'toolbar-web-split-long');
  await page.keyboard.press('Control+s');
  await expect(page.locator('.notes-status')).toContainText('本机副本');
  await page.reload();
  await visit(page, 'web');
  await expect(source(page)).toHaveValue(/\| -------: \| ---- \| ---- \|/);
  await expect(cell).toHaveAttribute('align', 'right');
  expect(errors).toEqual([]);
});

test('keyboard resizing validates limits, confirms content loss and supports undo', async ({ page }) => {
  const errors = await setup(page, 'local', true);
  await body(page).locator('td').last().click();
  await expectBar(page);
  await page.keyboard.press('Alt+F10');
  await expect(toolbar(page).locator('button').first()).toBeFocused();
  await page.keyboard.press('Enter');
  const dialog = resize(page);
  await dialog.locator('[name=columns]').fill('3000');
  await expect(dialog.getByRole('button', { name: '应用' })).toBeDisabled();
  await dialog.locator('[name=columns]').fill('2');
  await dialog.locator('[name=rows]').fill('2');
  await dialog.getByRole('button', { name: '确认缩小' }).click();
  await expect(tables(page).locator('th')).toHaveText(['时间', '地点']);
  await expect(tables(page).locator('td')).toHaveText(['09:00', '**湖畔咖啡馆**']);
  await page.keyboard.press('Control+z');
  await expect(tables(page).locator('tr')).toHaveCount(4);
  await expect(tables(page).locator('th').last()).toHaveAttribute('align', 'right');
  await expect(tables(page)).toContainText('河畔餐厅');
  expect(errors).toEqual([]);
});

test.describe('mouse resize preview', () => {
  test.use({ hasTouch: false });

  test('pressing Enter over a smaller size requires confirmation before removing cells', async ({ page }) => {
    const errors = await setup(page, 'local', false);
    await tables(page).locator('td').last().click();
    await toolbar(page).getByRole('button', { name: '调整表格' }).click();
    const panel = resize(page);
    await panel.getByRole('button', { name: '2 × 2' }).hover();
    await expect(panel.locator('h2 span')).toHaveText('2 × 2');
    await expect(panel.getByRole('alert')).toBeEmpty();
    await page.keyboard.press('Enter');
    await expect(panel.getByRole('alert')).toContainText('删除');
    await expect(panel.getByRole('button', { name: '确认缩小' })).toBeFocused();
    await expect(tables(page)).toContainText('河畔餐厅');
    await page.keyboard.press('Escape');
    await expect(tables(page).locator('tr')).toHaveCount(4);
    expect(errors).toEqual([]);
  });
});

test('source typing grows and shrinks only the selected column without moving the caret', async ({ page }) => {
  const errors = await setup(page, 'web', false);
  await switchMode(page, 'sv');
  const input = source(page);
  await input.fill(short + '\n');
  const cell = tables(page).locator('td').first();
  await expect(tables(page).locator('th').first()).toHaveText('sf');
  for (const [action, align, marker] of [
    ['左对齐', 'left', ':---'], ['居中', 'center', ':--:'], ['右对齐', 'right', '---:'],
  ]) {
    await cell.click();
    const button = toolbar(page).getByRole('button', { name: action });
    await button.click();
    await expect(input).toHaveValue(new RegExp('\\| ' + marker + ' \\| ---- \\| ---- \\|'));
    await expect(cell).toHaveAttribute('align', align);
    await expect(button).toHaveAttribute('aria-pressed', 'true');
    await page.mouse.move(0, 0);
    await capture(page, 'alignment-web-' + align);
  }
  await input.focus();
  await page.keyboard.type('asfaasfa');
  await expect(input).toHaveValue(longRight);
  await expect(cell).toHaveText('asfaasfa');
  await expect(toolbar(page)).toBeVisible();
  await capture(page, 'alignment-web-long');
  await page.keyboard.press('Backspace');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.insertText('X');
  await expect(input).toHaveValue(/\| -------: \| ---- \| ---- \|\n\| asfaasXf /);
  await input.evaluate(el => {
    if (!(el instanceof HTMLTextAreaElement)) throw Error('Missing source');
    const start = el.value.indexOf('asfaasXf');
    el.setSelectionRange(start, start + 8);
  });
  await page.keyboard.insertText('雨伞');
  await expect(input).toHaveValue(/\| ---: \| ---- \| ---- \|\n\| 雨伞 /);
  await expect(cell).toHaveText('雨伞');
  expect(errors).toEqual([]);
});

test('composing Chinese in a table changes the source width only after commit', async ({ page }) => {
  const errors = await setup(page, 'local', false);
  await switchMode(page, 'sv');
  const input = source(page);
  await input.fill(prefix + short + suffix);
  const cell = tables(page).locator('td').first();
  await expect(tables(page).locator('th').first()).toHaveText('sf');
  await cell.click();
  await toolbar(page).getByRole('button', { name: '居中' }).click();
  await expect(input).toHaveValue(padded(' sf ', ':--:'));
  await input.focus();
  const session = await page.context().newCDPSession(page);
  try {
    await session.send('Input.imeSetComposition', { text: 'shanghaishi', selectionStart: 11, selectionEnd: 11 });
    await expect(input).toHaveValue(/\| :--: \| ---- \| ---- \|\n\| shanghaishi/);
    await session.send('Input.insertText', { text: '上海市' });
  } finally { await session.detach(); }
  await expect(input).toHaveValue(/\| :----: \| ---- \| ---- \|\n\| 上海市 /);
  const value = await input.inputValue();
  expect(value.startsWith(prefix) && value.endsWith(suffix)).toBe(true);
  await expect(cell).toHaveText('上海市');
  expect(errors).toEqual([]);
});

for (const dark of [false, true]) {
  test('phone matches the Android offline toolbar flow in ' + (dark ? 'dark' : 'light'), async ({ page }) => {
    await page.setViewportSize({ width: 393, height: 834 });
    const label = dark ? 'phone-toolbar-dark-1.3' : 'phone-toolbar-light-1.0';
    const storage = await startNotes(page, { mode: 'phone', dark, size: dark ? 18 : 14, cloud: new Directory() });
    await visit(page, 'phone');
    await create(page);
    storage.offline = true;
    await sync(page);
    await expect(page.locator('.notes-notice')).toContainText('暂时无法同步');
    await pasteMarkdown(page, '明早==九点==从**南门**出发，带上*相机*和~~雨伞~~。Weekend');
    await expect(body(page).locator('mark')).toHaveText('九点');
    await body(page).press('Control+Home');
    await capture(page, label + '-inline');
    const editor = frame(page);
    await editor.locator('.vditor-toolbar [data-type=more]').tap();
    await editor.locator('.vditor-toolbar [data-type=table]').tap();
    await editor.getByRole('button', { name: '4 × 3' }).tap();
    await tables(page).locator('th').nth(1).tap();
    const bar = toolbar(page);
    await bar.getByRole('button', { name: '居中' }).tap();
    const header = tables(page).locator('th').nth(1);
    await expect(header).toHaveAttribute('align', 'center');
    await expect(header).toHaveCSS('text-align', /^(?:-webkit-)?center$/);
    await capture(page, label + '-selected');
    await bar.getByRole('button', { name: '更多' }).tap();
    await expect(menu(page).getByRole('menuitem')).toHaveCount(12);
    await capture(page, label + '-more');
    await page.keyboard.press('Escape');
    await bar.getByRole('button', { name: '调整表格' }).tap();
    await expect(resize(page).locator('h2 span')).toHaveText('3 × 4');
    await capture(page, label + '-resize');
    await resize(page).getByRole('button', { name: '4 × 5' }).tap();
    await expect(tables(page).locator('tr')).toHaveCount(5);
    await expect(tables(page).locator('th')).toHaveCount(4);
    await capture(page, label + '-resized');
    await bar.getByRole('button', { name: '删除表格' }).tap();
    await expect(tables(page)).toHaveCount(0);
    await editor.locator('.vditor-toolbar [data-type=undo]').tap();
    await expect(tables(page).locator('tr')).toHaveCount(5);
  });
}

test('wide tables keep their controls in view and release them on blur', async ({ page }) => {
  await page.setViewportSize({ width: 994, height: 730 });
  const errors = await setup(page, 'remote', true, 18);
  await tables(page).locator('td').last().click();
  const button = toolbar(page).getByRole('button', { name: '调整表格' });
  await button.click();
  await resize(page).getByRole('button', { name: '3 × 4' }).click();
  await expectBar(page);
  await button.click();
  await resize(page).locator('[name=columns]').fill('14');
  await resize(page).locator('[name=rows]').fill('24');
  await resize(page).getByRole('button', { name: '应用' }).click();
  const last = tables(page).locator('tr').nth(11).locator('td').last();
  await last.click();
  await expect.poll(() => tables(page).evaluate(el => el.scrollLeft)).toBeGreaterThan(0);
  await expect(toolbar(page)).toBeInViewport({ ratio: .99 });
  await toolbar(page).getByRole('button', { name: '右对齐' }).click();
  await expect(last).toHaveAttribute('align', 'right');
  await capture(page, 'toolbar-remote-wide');
  await title(page).click();
  await expect(toolbar(page)).toBeHidden();
  expect(errors).toEqual([]);
});
