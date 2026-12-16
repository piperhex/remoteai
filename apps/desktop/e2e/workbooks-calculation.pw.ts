import { expect, test, type Page } from '@playwright/test';
import { resolve } from 'node:path';
import { book, capture, edit, formula, frame, ready, row, select, start, visit, type Mode } from './workbooks-support';

type Sheet = { rows: Map<number, Map<number, { value: unknown; formula?: string; styleId?: number }>> };
type Editor = HTMLElement & { workbook: { sheets: Sheet[] }; activeSheet: number };

async function cells(page: Page, refs: string[]) {
  return book(page).evaluate((element, refs) => {
    const editor = element as Editor;
    const sheet = editor.workbook.sheets[editor.activeSheet];
    return refs.map(address => sheet.rows.get(Number(address.slice(1)) - 1)?.get(address.charCodeAt(0) - 65)?.value);
  }, refs);
}

async function exportFile(page: Page) {
  const saved = page.waitForEvent('download', { timeout: 15000 });
  await frame(page).locator('.tools button').first().click();
  return await saved;
}

async function importFile(page: Page, filename: string, mobile = false) {
  const picked = page.waitForEvent('filechooser');
  if (mobile) {
    await frame(page).locator('.more').tap();
    await frame(page).locator('[data-action=import]').tap();
  } else await page.locator('.workbook-library button[title*="xlsx"]').click();
  await (await picked).setFiles(filename);
}

const formulas = [
  'SUM(A1:A3)', 'AVERAGE(A1:A2)', 'IF(A1>100,"高","低")', 'SUMIFS(A1:A3,B1:B3,"交通")',
  'COUNTIF(A1:A3,">100")', 'VLOOKUP(A1,A1:B3,2,FALSE)', 'XLOOKUP("交通",B1:B3,A1:A3)',
  'INDEX(A1:A3,MATCH("交通",B1:B3,0))', 'IFERROR(A1/0,A1)', "'汇总'!$A$1+A1", 'ROUND(A1/3,2)',
  'LET(amount,A1,amount+10)', 'SUMPRODUCT(A1:A2,A1:A2)', 'YEAR(DATE(2000+A1,3,1))',
  'TEXTJOIN("-",TRUE,B1:B2,A1)', 'FILTER(A1:A3,B1:B3="交通")', 'UNIQUE(A1:A3)', 'SORT(A1:A3)', 'SEQUENCE(3,1,A1,2)',
];
const addresses = formulas.map((_, i) => i < 15 ? 'D' + (i + 1) : 'F' + (1 + (i - 15) * 4));

async function verifyFunctions(page: Page, value: number) {
  const high = value > 100;
  const results = [value + 200, (value + 80) / 2, high ? '高' : '低', value + 120,
    high ? 2 : 1, '交通', value, value, value, value + 15, Math.round(value / 3 * 100) / 100,
    value + 10, value ** 2 + 6400, 2000 + value, '交通-餐饮-' + value, value, value, Math.min(value, 80), value,
    120, 80, Math.max(120, value), value + 4];
  const refs = [...addresses, 'F2', 'F6', 'F11', 'F15'];
  await expect.poll(() => cells(page, refs), { timeout: 5000 }).toEqual(results);
}

async function prepareWorkbook(page: Page, mode: Mode) {
  await start(page, mode);
  if (mode !== 'phone') await page.setViewportSize({ width: 1940, height: 990 });
  await visit(page, mode);
  await page.locator('.workbook-add').click();
  await ready(page, '工作簿1');
  const editor = frame(page);
  await editor.locator('.xst-add').click();
  const tabs = editor.locator('.xst-tab');
  await expect(tabs).toHaveCount(2);
  await tabs.last().dblclick();
  const rename = editor.locator('.xst-rename');
  await rename.fill('汇总');
  await rename.press('Enter');
  await edit(page, 'A1', '15');
  await tabs.first().click();
  for (const [i, amount] of [120, 80, 120].entries()) {
    await edit(page, 'A' + (i + 1), String(amount));
    await edit(page, 'B' + (i + 1), i === 1 ? '餐饮' : '交通');
  }
  for (const [i, input] of formulas.entries()) await edit(page, addresses[i], '=' + input);
  await verifyFunctions(page, 120);
}

async function roundTrip(page: Page, mode: Mode) {
  await prepareWorkbook(page, mode);
  const editor = frame(page);
  const label = mode === 'phone' ? mode : mode + '-wide';
  await page.context().setOffline(true);
  await edit(page, 'A1', '65');
  await verifyFunctions(page, 65);
  await select(page, 'D4');
  await capture(page, label + '-formulas');
  await editor.locator('.title button').first().click();
  await row(page).first().click();
  await ready(page, '工作簿1');
  await verifyFunctions(page, 65);
  await page.context().setOffline(false);
  const file = await exportFile(page);
  expect(file.suggestedFilename()).toEqual('工作簿1.xlsx');
  const filename = test.info().outputPath('导出.xlsx');
  await file.saveAs(filename);
  await editor.locator('.title button').first().click();
  await row(page).first().click();
  await ready(page, '工作簿1');
  await verifyFunctions(page, 65);
  await edit(page, 'A1', '155');
  await verifyFunctions(page, 155);
  await importFile(page, filename, mode === 'phone');
  await ready(page, '导出');
  await verifyFunctions(page, 65);
  await edit(page, 'A1', '155');
  await verifyFunctions(page, 155);
  await select(page, 'D10');
  await expect(formula(page)).toHaveValue(/汇总.*\$A\$1/);
  await capture(page, label + '-reopened');
  await editor.locator('.title button').first().click();
  await expect(row(page)).toHaveCount(2);
}

for (const mode of ['local', 'remote', 'web', 'phone'] as const) {
  test.describe(mode, () => {
    test.use({ isMobile: mode === 'phone', hasTouch: mode === 'phone' });
    test('19 formula cases, spills, recalculation, offline reopen and xlsx interchange',
      async ({ page }) => roundTrip(page, mode));
  });
}

if (process.env.WORKBOOK_EXCEL_DIR) test('edits a workbook made in Microsoft Excel', async ({ page }) => {
  const directory = process.env.WORKBOOK_EXCEL_DIR!;
  await start(page, 'web');
  await page.setViewportSize({ width: 1860, height: 980 });
  await visit(page, 'web');
  await importFile(page, resolve(directory, 'excel-source.xlsx'));
  await ready(page, 'excel-source');
  await expect(frame(page).locator('.xst-tab')).toHaveText(['明细', '汇总']);
  expect(await cells(page, ['B2'])).toEqual([120]);
  await edit(page, 'B2', '140');
  await select(page, 'B2');
  await capture(page, 'web-import-excel');
  await frame(page).locator('.xst-tab').last().click();
  await expect.poll(() => cells(page, ['B1', 'B2'])).toEqual([580, 140]);
  await select(page, 'B1');
  await capture(page, 'web-chinese-reference');
  await frame(page).locator('.xst-tab').first().click();
  const exported = await exportFile(page);
  await exported.saveAs(resolve(directory, 'excel-export.xlsx'));
});
