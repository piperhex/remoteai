import { expect, test, type Locator, type Page } from '@playwright/test';
import { book, capture, edit, formula, frame, ready, row, select, start, visit } from './workbooks-support';

type Point = { x: number; y: number };
async function center(node: Locator) {
  const box = (await node.boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

async function captureDialog(page: Page, name: string) {
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog).not.toHaveClass(/ant-zoom-/);
  await expect(dialog).toHaveCSS('opacity', '1');
  await expect(dialog).toBeInViewport({ ratio: .99 });
  await capture(page, name);
}

async function drag(page: Page, from: Point, to: Point, touch: boolean) {
  if (!touch) {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 10 });
    await page.mouse.up();
    return;
  }
  const session = await page.context().newCDPSession(page);
  try {
    await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [from] });
    for (let step = 1; step <= 6; step++) {
      const x = from.x + (to.x - from.x) * step / 6;
      const y = from.y + (to.y - from.y) * step / 6;
      await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y }] });
    }
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  } finally { await session.detach(); }
}

async function hold(page: Page, target: Locator | Point) {
  const session = await page.context().newCDPSession(page);
  const point = 'x' in target ? target : await center(target);
  try {
    await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
    await page.waitForTimeout(750);
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  } finally { await session.detach(); }
}

test.describe('editor context menus', () => {
  test.use({ hasTouch: true, isMobile: true });
  test('right-click and touch hold expose the same cell and sheet commands', async ({ page }) => {
    await start(page, 'phone');
    await visit(page, 'phone');
    await page.locator('.workbook-add').click();
    await ready(page, '工作簿1');
    const editor = frame(page);
    const menu = editor.locator('office-ui-context-menu [role^=menuitem]:visible');
    for (const kind of ['cell', 'sheet']) {
      const point = kind === 'cell' ? await pointAt(page, 'B3') : await center(editor.locator('.xst-tab').first());
      await page.mouse.click(point.x, point.y, { button: 'right' });
      await expect(menu.first()).toBeVisible();
      const actions = await menu.allTextContents();
      expect(actions.length).toBeGreaterThan(2);
      await page.keyboard.press('Escape');
      await expect(menu.first()).toBeHidden();
      await hold(page, point);
      await expect(menu).toHaveText(actions);
      await capture(page, 'phone-' + kind + '-menu');
      await page.keyboard.press('Escape');
      await expect(menu.first()).toBeHidden();
    }
  });
});

async function pointAt(page: Page, address: string) {
  await select(page, address);
  const editor = frame(page);
  await expect(editor.locator('.xfb-name')).toHaveValue(address);
  // The grid paints the selection overlay in the next frame. Read coordinates after that paint.
  const outline = editor.locator('.xg-outline:visible').first();
  await outline.evaluate(() => new Promise<void>(resolve => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
  }));
  return center(outline);
}

async function pointFormula(page: Page, touch: boolean, label: string) {
  const field = formula(page);
  await edit(page, 'A1', '120');
  await edit(page, 'A2', '80');
  const a1 = await pointAt(page, 'A1');
  const a2 = await pointAt(page, 'A2');
  expect(a2.y).toBeGreaterThan(a1.y);
  await select(page, 'B1');
  await field.click();
  await page.keyboard.insertText('=SUM(');
  await drag(page, a1, a2, touch);
  await expect(field).toHaveValue(/^=SUM\(A1:A2\)?$/);
  await capture(page, label + '-reference');
  await field.press('Enter');
  await pointAt(page, 'B1');
  await expect(field).toHaveValue('=SUM(A1:A2)');
}

async function history(page: Page, touch: boolean, label: string) {
  const editor = frame(page);
  const handle = editor.locator('.xg-handle:visible').first();
  const initial = await center(handle);
  await drag(page, initial, { x: initial.x, y: initial.y + 29 }, touch);
  await select(page, 'B2');
  await expect(formula(page)).toHaveValue('=SUM(A2:A3)');
  await editor.getByRole('button', { name: '撤销', exact: true }).click();
  await select(page, 'B2');
  await expect(formula(page)).toHaveValue('');
  await editor.getByRole('button', { name: '重做', exact: true }).click();
  await select(page, 'B2');
  await expect(formula(page)).toHaveValue('=SUM(A2:A3)');
  await editor.getByRole('tab', { name: '开始', exact: true }).first().click();
  if (touch) await editor.getByRole('button', { name: '字体', exact: true }).click();
  await editor.getByRole('button', { name: /加粗/ }).first().click();
  const style = () => book(page).evaluate(node => {
    type Sheet = { rows: Map<number, Map<number, { styleId: number }>> };
    const editor = node as HTMLElement & { workbook: { sheets: Sheet[] } };
    return editor.workbook.sheets[0].rows.get(1)?.get(1)?.styleId;
  });
  await expect.poll(style).toBeGreaterThan(0);
  await capture(page, label + '-format');
}

for (const mode of ['local', 'remote', 'web', 'phone'] as const) {
  const touch = mode === 'phone';
  test.describe(mode, () => {
    test.use({ isMobile: touch, hasTouch: touch });
    test('points at a range, fills a formula, undoes, redoes and formats', async ({ page }) => {
      await start(page, mode);
      await visit(page, mode);
      await page.locator('.workbook-add').click();
      await ready(page, '工作簿1');
      if (touch) {
        await expect(page.locator('.mobile-tabbar')).toBeHidden();
        const strip = await frame(page).locator('.xve-ribbon .head').first().boundingBox();
        expect(strip?.height).toBeLessThan(56);
      }
      await pointFormula(page, touch, mode);
      await history(page, touch, mode);
    });

    test('renames and deletes a workbook from a context menu', async ({ page }) => {
      await start(page, mode, 19, true);
      if (!touch) await page.setViewportSize({ width: 1080, height: 760 });
      await visit(page, mode);
      await page.locator('.workbook-add').click();
      await ready(page, '工作簿1');
      await edit(page, 'A1', '=AVERAGE(10,20,30)');
      await select(page, 'A1');
      await capture(page, mode + '-dark-19-narrow');
      await frame(page).locator('.title button').first().click();
      const file = row(page).first();
      await expect(file).toBeVisible();
      if (touch) await hold(page, file);
      else await file.click({ button: 'right' });
      const menu = page.locator('.workbook-menu:visible');
      const actions = menu.locator('.ant-dropdown-menu-item');
      await expect(actions).toHaveText(['重命名', '导入 .xlsx', '导出 .xlsx', '删除工作簿']);
      await expect(menu).not.toHaveClass(/ant-slide-/);
      await expect(menu).toHaveCSS('opacity', '1');
      await expect(menu).toBeInViewport({ ratio: .99 });
      await capture(page, mode + '-dark-19-menu');
      await actions.first().click();
      await page.getByRole('textbox', { name: '工作簿名称' }).fill('统计表');
      await captureDialog(page, mode + '-dark-19-rename');
      await page.getByRole('button', { name: /^保\s*存$/ }).click();
      await expect(file).toContainText('统计表');
      await file.click({ button: 'right' });
      await actions.last().click();
      await expect(page.getByText('确定删除“统计表”吗？删除后无法恢复。')).toBeVisible();
      await captureDialog(page, mode + '-dark-19-delete');
      await page.getByRole('button', { name: '删除工作簿' }).click();
      await expect(row(page)).toHaveCount(0);
      await visit(page, mode);
      await expect(row(page)).toHaveCount(0);
    });
  });
}
