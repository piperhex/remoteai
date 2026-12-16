import { expect, test } from '@playwright/test';
import { capture, edit, formula, frame, ready, row, select, start, visit } from './workbooks-support';

for (const mode of ['local', 'remote', 'web', 'phone'] as const) {
  test.describe(mode, () => {
    test.use({ hasTouch: mode === 'phone', isMobile: mode === 'phone' });
    test('keeps uncommitted input while switching, renaming and reopening workbooks', async ({ page }) => {
      const errors: string[] = [];
      page.on('pageerror', error => errors.push(error.message.slice(0, 120)));
      page.on('console', event => {
        if (event.type() === 'error' && /(?:workbook|nonce|script-src)/i.test(event.text())) {
          console.error(event.text().slice(0, 200));
        }
      });
      await start(page, mode);
      const label = mode + '-light-14';
      await visit(page, mode, label);
      await capture(page, label + '-welcome');
      await page.locator('.workbook-add').click();
      await ready(page, '工作簿1');
      const editor = frame(page);
      await capture(page, label + '-blank');
      await edit(page, 'A1', '120');
      await edit(page, 'A2', '80');
      await select(page, 'A3');
      await formula(page).fill('=SU');
      await expect(editor.locator('.xg-assist-option[data-name=SUM]')).toBeVisible();
      await capture(page, label + '-suggestions');
      await formula(page).fill('=SUM(A1:A2)');
      await formula(page).press('Enter');
      await editor.locator('.filename').click();
      await page.getByRole('textbox', { name: '工作簿名称' }).fill('差旅预算');
      await page.getByRole('button', { name: /^保\s*存$/ }).click();
      await ready(page, '差旅预算');
      await select(page, 'A3');
      await expect(formula(page)).toHaveValue('=SUM(A1:A2)');
      await capture(page, label + '-calculated');
      await select(page, 'B1');
      await formula(page).fill('未按回车');
      if (mode === 'phone') {
        await editor.locator('.more').click();
        await editor.locator('[data-action=create]').click();
      } else await page.locator('.workbook-add').click();
      await ready(page, '工作簿1');
      await expect(formula(page)).toHaveValue('');
      await editor.getByRole('button', { name: '返回工作簿列表' }).click();
      await expect(row(page)).toHaveCount(2);
      await capture(page, label + '-list');
      await page.getByRole('searchbox').fill('预算');
      await expect(row(page)).toHaveCount(1);
      await row(page).first().click();
      await ready(page, '差旅预算');
      await select(page, 'B1');
      await expect(formula(page)).toHaveValue('未按回车');
      await visit(page, mode);
      await row(page).filter({ hasText: '差旅预算' }).click();
      await ready(page, '差旅预算');
      await select(page, 'A3');
      await expect(formula(page)).toHaveValue('=SUM(A1:A2)');
      expect(errors).toEqual([]);
    });
  });
}
