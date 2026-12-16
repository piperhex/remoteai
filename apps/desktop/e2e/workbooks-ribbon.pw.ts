import { expect, test, type Page } from '@playwright/test';
import { book, capture, edit, formula, frame, ready, row, select, start, visit } from './workbooks-support';

async function insertSum(page: Page, screenshot?: string) {
  const editor = frame(page);
  const dialog = editor.locator('[data-dialog="insert-function"]');
  await editor.getByRole('button', { name: '插入函数', exact: true }).first().click();
  const search = dialog.locator('input').first();
  await search.fill('sum');
  await search.press('Enter');
  await expect(dialog.getByRole('listbox').getByRole('option', { selected: true })).toHaveText('SUM');
  await expect(dialog.locator('.xve-syntax')).toHaveText(/^SUM\(/);
  await dialog.locator('input').last().fill('2,8');
  if (screenshot) await capture(page, screenshot);
  await dialog.locator('.xve-btn-primary').click();
  await expect(dialog).toHaveCount(0);
}

async function value(page: Page) {
  return book(page).evaluate(node => {
    type Sheet = { rows: Map<number, Map<number, { value: number }>> };
    return (node as HTMLElement & { workbook: { sheets: Sheet[] } }).workbook.sheets[0].rows.get(0)?.get(0)?.value;
  });
}

for (const mode of ['local', 'remote', 'web', 'phone'] as const) {
  test.describe(mode, () => {
    test.use({ hasTouch: mode === 'phone', isMobile: mode === 'phone' });
    test('inserts fx arguments once, cancels cleanly and reopens the calculated cell', async ({ page }) => {
      await start(page, mode);
      await visit(page, mode);
      await page.locator('.workbook-add').click();
      await ready(page, '工作簿1');
      const editor = frame(page);
      const field = formula(page);
      await insertSum(page, mode + '-fx');
      await expect(field).toHaveValue('=SUM(2,8)');
      await expect.poll(() => value(page)).toBe(10);
      await editor.locator('.xfb-fx').click();
      const dialog = editor.locator('[data-dialog="insert-function"]');
      await dialog.getByRole('button', { name: '取消' }).click();
      await expect(dialog).toHaveCount(0);
      await expect(field).toHaveValue('=SUM(2,8)');
      await editor.locator('.title button').first().click();
      await row(page).first().click();
      await ready(page, '工作簿1');
      await select(page, 'A1');
      await expect(field).toHaveValue('=SUM(2,8)');
      await expect.poll(() => value(page)).toBe(10);
      await field.click();
      await field.press('Control+a');
      await page.keyboard.insertText('=1+');
      await expect(field).toHaveValue('=1+');
      await insertSum(page);
      await expect(field).toHaveValue('=1+SUM(2,8)');
      await editor.locator('.xfb-enter').click();
      await expect.poll(() => value(page)).toBe(11);
    });
  });
}

test('uses the name box, number and cell formatting, ribbon tabs and status bar zoom', async ({ page }) => {
  await start(page, 'web');
  await page.setViewportSize({ width: 2130, height: 965 });
  await visit(page, 'web');
  await page.locator('.workbook-add').click();
  await ready(page, '工作簿1');
  const editor = frame(page);
  const button = (name: string) => editor.getByRole('button', { name, exact: true }).first();
  const address = editor.locator('.xfb-name');
  await edit(page, 'C3', '0.5');
  await address.fill('C3');
  await address.press('Enter');
  await expect(formula(page)).toHaveValue('0.5');
  for (const name of ['加粗', '居中', '填充颜色', '百分比样式']) await button(name).click();
  const format = () => book(page).evaluate(node => {
    const editor = node as HTMLElement & { getToolbarProps(): Record<string, unknown> };
    const { bold, alignment, numberFormat, activeCell } = editor.getToolbarProps();
    return { bold, alignment, numberFormat, activeCell };
  });
  const expected = { bold: true, alignment: 'center', numberFormat: '0%', activeCell: 'C3' };
  await expect.poll(format).toEqual(expected);
  await button('放大').click();
  await expect(editor.getByRole('slider')).toHaveValue('110');
  await capture(page, 'web-formats-zoom');
  await button('缩小').click();
  await expect(editor.getByRole('slider')).toHaveValue('100');
  for (const name of ['插入', '页面布局', '公式', '数据', '审阅', '视图', '开始']) {
    const tab = editor.getByRole('tab', { name, exact: true }).first();
    await tab.click();
    await expect(tab).toHaveAttribute('aria-selected', 'true');
    if (name === '公式') await capture(page, 'web-ribbon-functions');
  }
  await editor.locator('.xve-ribbon .head .file').click();
  await expect(editor.locator('.files button')).toHaveCount(7);
  await capture(page, 'web-file-menu');
  await editor.locator('[data-action=back]').click();
  await row(page).first().click();
  await ready(page, '工作簿1');
  await select(page, 'C3');
  await expect.poll(format).toEqual(expected);
});
