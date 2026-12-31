import { expect, type Locator, type Page } from '@playwright/test';

async function reviseClaudeProject(page: Page, capture: (name: string) => Promise<unknown>) {
  const pane = page.locator('.cli-gui-codex-content:visible');
  const access = pane.getByRole('button', { name: /^访问权限：/ });
  await access.click();
  const edits = page.getByRole('menuitemradio', { name: '自动批准文件编辑', exact: true });
  await expect(edits).toBeVisible();
  await expect(page.getByRole('menuitemradio', { name: '计划模式', exact: true })).toHaveCount(0);
  await edits.click();
  await expect(access).toContainText('自动批准文件编辑');
  const original = pane.getByText(/检查 storefront/).first();
  await original.hover();
  await pane.getByRole('button', { name: '编辑消息', exact: true }).click();
  const input = page.getByRole('textbox', { name: '编辑消息内容', exact: true });
  const revised = '请在项目电脑上只检查 README。';
  await input.fill(revised);
  await capture('claude-edit');
  await page.getByRole('button', { name: '发送', exact: true }).click();
  await expect(input).toBeHidden();
  await expect(original).toHaveCount(0);
  await expect(pane.getByText(revised, { exact: true })).toHaveCount(1);
  await page.getByRole('button', { name: '允许这一次', exact: true }).click();
  await expect(page.getByText(/已编辑 1 个文件/).first()).toBeVisible({ timeout: 12_000 });
  await expect(access).toContainText('自动批准文件编辑');
}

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
  if (engine === 'Claude') await reviseClaudeProject(page, capture);
}
