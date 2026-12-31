import { expect, test } from '@playwright/test';
import { diagnosticsUpdates } from './diagnostics-updates';

for (const width of [390, 1280]) {
  test(`collapses repeated errors into a single yellow row at ${width}px`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/e2e/error-diagnostics-harness.html');
    const notice = page.locator('[data-request-error]');
    await expect(notice).toHaveCount(1);
    await expect(notice).toHaveAttribute('data-request-error', 'last:error:0');
    await expect(page.getByRole('button', { name: '×3' })).toHaveAttribute('aria-expanded', 'false');
    const summary = notice.locator('summary');
    const preview = summary.locator('[role="status"]');
    await expect(preview).toHaveCSS('white-space', 'nowrap');
    await expect(preview).toHaveCSS('text-overflow', 'ellipsis');
    await expect(preview).toHaveCSS('color', 'rgb(193, 139, 37)');
    await expect(preview).toHaveText('本次回复遇到问题，已中断。');
    await expect(notice).not.toContainText('读取响应时连接已关闭');
    await expect(notice.locator('pre')).toHaveCount(0);
    await expect(page.getByRole('button', { name: '重试', exact: true })).toHaveCount(1);
    await page.screenshot({ path: info.outputPath('collapsed-errors.png') });
    await summary.click();
    await expect(notice.locator('pre')).toContainText('读取响应时连接已关闭');
    expect((await notice.locator('pre').boundingBox())!.width).toBeLessThanOrEqual(400);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await summary.click();
    await expect(notice.locator('pre')).toHaveCount(0);
  });
}

test('exports logs and keeps an open raw record stable across pushes', async ({ page }, info) => {
  const entry = { id: 42, createdAt: '2026-10-22T01:02:03Z', source: 'proxy',
    message: '读取上游响应失败：连接意外关闭 (os error 10054)', statusCode: 502 };
  const first = { entries: [entry], total: 1, page: 1, hasMore: false, snapshotId: 42 };
  const second = { ...entry, id: 43, message: '新收到的错误记录' };
  const latest = { ...first, entries: [second, entry], total: 2, snapshotId: 43 };
  const feed = await diagnosticsUpdates(page, {
    snapshot: input => input.operation === 'errorLogs' ? first : [],
    invoke: command => command.includes('unlimited') ? false : [],
  });
  await page.goto('/e2e/error-diagnostics-harness.html?logs');
  const exportButton = page.getByRole('button', { name: '导出日志', exact: true });
  await expect(exportButton).toBeVisible();
  expect((await exportButton.boundingBox())!.x).toBeGreaterThan(900);
  await exportButton.click();
  await expect(page.getByLabel('导出次数')).toHaveText('1');
  await page.getByRole('button', { name: '查看', exact: true }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  expect(JSON.parse((await page.getByRole('dialog').locator('pre').textContent())!)).toEqual(entry);
  await feed.push('errorLogs', latest);
  await expect(page.getByRole('button', { name: '查看', exact: true, includeHidden: true })).toHaveCount(2);
  expect(JSON.parse((await page.getByRole('dialog').locator('pre').textContent())!)).toEqual(entry);
  expect(feed.commands).not.toContain('list_error_logs');
  await page.screenshot({ path: info.outputPath('raw-log.png'), animations: 'disabled' });
  await page.getByRole('dialog').getByRole('button', { name: /关\s*闭/ }).click();
  const switcher = page.getByRole('radiogroup', { name: '日志诊断' });
  const errors = switcher.getByRole('radio', { name: '错误日志' });
  const proxy = switcher.getByRole('radio', { name: '代理日志' });
  await expect(errors).toBeChecked();
  await errors.press('ArrowRight');
  await expect(proxy).toBeChecked();
  await expect.poll(() => feed.count('errorLogs')).toBe(0);
  await expect(exportButton).toHaveCount(0);
  await proxy.press('ArrowLeft');
  await expect(errors).toBeChecked();
  await expect.poll(() => feed.count('errorLogs')).toBe(1);
  expect(feed.commands).not.toContain('list_error_logs');
  await expect(exportButton).toBeVisible();
  await page.screenshot({ path: info.outputPath('log-diagnostics.png') });
});
