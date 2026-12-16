import { expect, test } from '@playwright/test';
import { capture, edit, formula, frame, ready, row, select, start, visit } from './workbooks-support';

test('creates a first file offline after the list loads and reopens it while still offline', async ({ page }) => {
  await start(page, 'web');
  await visit(page, 'web');
  await expect(frame(page).locator('xlsx-editor')).toBeAttached({ timeout: 15000 });
  await page.context().setOffline(true);
  await page.locator('.workbook-add').click();
  await ready(page, '工作簿1');
  await formula(page).fill('=AVERAGE(20,40)');
  await frame(page).locator('.title button').first().click();
  await row(page).first().click();
  await ready(page, '工作簿1');
  await select(page, 'A1');
  await expect(formula(page)).toHaveValue('=AVERAGE(20,40)');
  await capture(page, 'web-offline-first');
});

test('saves the active input on exit and recovers from a broken xlsx import', async ({ page }) => {
  await start(page, 'web');
  await visit(page, 'web');
  await page.locator('.workbook-add').click();
  await ready(page, '工作簿1');
  await formula(page).fill('=SUM(3,4)');
  await page.locator('.workbook-library header button').first().click();
  const entry = page.getByRole('button', { name: '表格', exact: true });
  await entry.click();
  await row(page).first().click();
  await ready(page, '工作簿1');
  await select(page, 'A1');
  await expect(formula(page)).toHaveValue('=SUM(3,4)');
  for (const name of ['宏.xlsm', '损坏.xlsx']) {
    const picker = page.waitForEvent('filechooser');
    await page.locator('.workbook-library button[title*="xlsx"]').click();
    const buffer = Buffer.from([80, 75, 3, 4, 0]);
    await (await picker).setFiles({ name, mimeType: 'application/octet-stream', buffer });
    const expected = name.endsWith('.xlsx') ? '无法打开工作簿' : '请选择未加密的 .xlsx 工作簿';
    await expect(page.locator('.workbook-notice:visible')).toContainText(expected);
    await expect(row(page)).toHaveCount(1);
    await expect(row(page).first()).toContainText('工作簿1');
  }
  await capture(page, 'web-rejected-import');
  await row(page).first().click();
  await ready(page, '工作簿1');
  await select(page, 'A1');
  await expect(formula(page)).toHaveValue('=SUM(3,4)');
});

test('simultaneous windows save separate copies without losing either edit', async ({ page, context }) => {
  await start(page, 'web');
  await visit(page, 'web');
  await page.locator('.workbook-add').click();
  await ready(page, '工作簿1');
  await edit(page, 'A1', '12');
  await frame(page).locator('.title button').first().click();
  await row(page).first().click();
  await ready(page, '工作簿1');
  const second = await context.newPage();
  await start(second, 'web');
  await visit(second, 'web');
  await row(second).first().click();
  await ready(second, '工作簿1');
  await edit(page, 'A1', '100');
  await frame(page).locator('.title button').first().click();
  await expect(page.locator('.workbook-editor')).toBeHidden();
  await edit(second, 'A1', '200');
  await ready(second, '工作簿1（副本）');
  await expect(row(second)).toHaveCount(2);
  await expect(second.locator('.workbook-notice')).toContainText('已另存为副本');
  await capture(second, 'web-conflict-copy');
  for (const [name, value] of [['工作簿1', '100'], ['工作簿1（副本）', '200']]) {
    await row(second).getByText(name, { exact: true }).click();
    await ready(second, name);
    await select(second, 'A1');
    await expect(formula(second)).toHaveValue(value);
  }
});
