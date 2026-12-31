import { expect, test, type Locator, type Page } from '@playwright/test';

const LARGE_GIT_FILE_COUNT = 12_000;

const fileLabel = (index: number) => `选择 src/generated/file-${String(index).padStart(5, '0')}.ts`;

async function expectVisibleRowsOnly(list: Locator, rowSelector = '.git-file') {
  await expect.poll(() => list.evaluate((element, selector) => {
    const viewport = element.getBoundingClientRect();
    const rows = Array.from(element.querySelectorAll(selector));
    return rows.length > 0 && rows.length < 30 && rows.every(row => {
      const bounds = row.getBoundingClientRect();
      return bounds.bottom > viewport.top && bounds.top < viewport.bottom;
    });
  }, rowSelector)).toBe(true);
}

async function openGit(page: Page, mode: string) {
  if (mode === 'web') {
    await page.getByRole('button', { name: '打开工具', exact: true }).click();
    await page.getByRole('button', { name: 'Git', exact: true }).click();
  } else await page.getByRole('button', { name: '打开 Git', exact: true }).click();
}

export function gitVirtualizationChecks(mode: string, url: string) {
  for (const enlarged of [false, true]) for (const dark of [false, true]) {
    const variant = (enlarged ? 'large narrow' : 'default') + (dark ? ', dark' : ', light');
    test(`${mode}: only visible changes mount among 12000 files (${variant})`,
      async ({ page }, info) => {
        const capture = (state: string) => page.screenshot({
          path: info.outputPath(`${mode}-${state}.png`), animations: 'disabled', caret: 'initial',
        });
        await page.setViewportSize({ width: enlarged ? 940 : 1440, height: 960 });
        await page.route(/^https:\/\/fonts\.(googleapis|gstatic)\.com\//, route => route.abort());
        await page.goto(`${url}?mode=${mode}&largeGit`
          + (enlarged ? '&font=20' : '&font=14') + (dark ? '&dark' : ''));
        await openGit(page, mode);
        const list = page.getByRole('tree', { name: 'Git 仓库', exact: true });
        await expect(page.getByRole('tab', { name: '提交', exact: true }))
          .toHaveAccessibleDescription(`${LARGE_GIT_FILE_COUNT} 个文件`);
        await expectVisibleRowsOnly(list);
        await expect(page.getByRole('checkbox', { name: fileLabel(0), exact: true })).toBeVisible();
        await expect(page.getByRole('checkbox', { name: fileLabel(1000), exact: true })).toHaveCount(0);
        await page.getByRole('checkbox', { name: '全选', exact: true }).check();
        await expect(page.getByRole('button', { name: `提交 ${LARGE_GIT_FILE_COUNT} 个文件`, exact: true }))
          .toBeDisabled();
        const rightEdge = await list.evaluate(element =>
          element.closest('.git-panel')!.getBoundingClientRect().right - element.getBoundingClientRect().right);
        expect(Math.abs(rightEdge)).toBeLessThanOrEqual(1);
        await list.hover();
        await page.mouse.wheel(0, await list.evaluate(element => element.scrollHeight));
        const last = page.getByRole('checkbox', { name: fileLabel(LARGE_GIT_FILE_COUNT - 1), exact: true });
        await expect(last).toBeVisible();
        await expect(last).toBeChecked();
        await expect(page.getByRole('checkbox', { name: fileLabel(0), exact: true })).toHaveCount(0);
        await expectVisibleRowsOnly(list);
        await page.getByRole('button', { name: '刷新 Git', exact: true }).click();
        await expect(last).toBeVisible();
        await expect(last).toBeChecked();
        await capture('changes-bottom');
        const lastRow = list.locator('[data-git-focus]').last();
        await lastRow.press('Home');
        await expect(list.locator('[data-git-focus]').first()).toBeFocused();
        await page.keyboard.press('End');
        await expect(last).toBeVisible();
        await expect(lastRow).toBeFocused();
        await page.keyboard.press('Home');
        const folder = page.getByRole('button', { name: '展开或收起 src/generated', exact: true });
        await folder.click();
        await expect(list.locator('.git-file-file')).toHaveCount(0);
        await expect(list.locator('.git-file')).toHaveCount(2);
        expect(await list.evaluate(element => element.scrollHeight === element.clientHeight)).toBe(true);
        await expect(list).toContainText(String(LARGE_GIT_FILE_COUNT));
        await capture('changes-collapsed');
        await folder.click();
        await expectVisibleRowsOnly(list);
        await page.getByRole('button', { name: '平铺', exact: true }).click();
        await expect(list.locator('.git-file-folder')).toHaveCount(0);
        await expectVisibleRowsOnly(list);
        await capture('changes-flat');
        await page.getByRole('tab', { name: '日志', exact: true }).click();
        await page.locator('.git-history-row').first().click();
        const committed = page.locator('.git-commit-files');
        await expectVisibleRowsOnly(committed, '.git-commit-file');
        await committed.hover();
        await page.mouse.wheel(0, await committed.evaluate(element => element.scrollHeight));
        await expect(committed.getByRole('button', {
          name: `查看 src/generated/file-${LARGE_GIT_FILE_COUNT - 1}.ts`, exact: true,
        })).toBeVisible();
        await expectVisibleRowsOnly(committed, '.git-commit-file');
        await capture('commit-files-bottom');
        await page.getByRole('button', { name: '返回提交记录', exact: true }).click();
        await page.getByRole('tab', { name: '提交', exact: true }).click();
        if (enlarged) await page.getByRole('separator', { name: '调整详情抽屉宽度' }).press('Home');
        await page.getByRole('button', { name: '文件浏览', exact: true }).click();
        await expect(page.locator('.git-file')).toHaveCount(0);
        await page.getByRole('tab', { name: 'Git', exact: true }).click();
        await expectVisibleRowsOnly(list);
        await page.getByRole('textbox', { name: '提交说明', exact: true }).fill('test: commit all visible and hidden files');
        await page.getByRole('button', { name: `提交 ${LARGE_GIT_FILE_COUNT} 个文件`, exact: true }).click();
        await expect(page.locator('body')).toHaveAttribute('data-git-submitted-count', String(LARGE_GIT_FILE_COUNT));
        await expect(list).toContainText('工作区没有未提交的改动。');
      });
  }
}
