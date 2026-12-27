import { expect, type Locator, type Page } from '@playwright/test';

export async function checkProjectReview(page: Page, options: {
  bound: Locator; engine: string; selector: Locator; capture: (name: string) => Promise<unknown>;
}) {
  const { bound, engine, selector, capture } = options;
  await expect(page.getByText(/已编辑 1 个文件/).first()).toBeVisible({ timeout: 12_000 });
  await page.getByRole('button', { name: '新对话', exact: true }).first().click();
  await expect(bound).toBeHidden();
  const title = engine === 'Codex' ? '检查 storefront 项目' : '新的项目任务';
  await page.getByText(title, { exact: true }).first().click();
  await expect(bound).toBeDisabled({ timeout: 12_000 });
  await expect(selector).toContainText(engine + ' GUI');
  await expect(page.getByText(/已编辑 1 个文件/).first()).toBeVisible({ timeout: 12_000 });
  await capture('restored');
  await page.getByRole('button', { name: '验收结果', exact: true }).first().click();
  const panel = page.locator('.chat-review-panel');
  await expect(panel).toContainText('windows-ci', { timeout: 15_000 });
  await expect(panel.getByRole('button', { name: '预览恢复' })).toHaveCount(0);
  await panel.getByRole('button', { name: '运行验证', exact: true }).click();
  await panel.getByRole('button', { name: '确认运行验证', exact: true }).click();
  await expect(panel.locator('[data-check-status="passed"]')).toHaveCount(1, { timeout: 12_000 });
  await capture('checks');
  await page.getByRole('button', { name: '关闭详情抽屉', exact: true }).click();
}
