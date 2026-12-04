import { expect, test } from '@playwright/test';

for (const [platform, mode, width] of [
  ['desktop-local', 'local', 1280], ['desktop-remote', 'remote', 1280],
  ['web-desktop', 'web', 1280], ['web-mobile', 'web', 390],
] as const) {
  test(`${platform} keeps a failed command and its output in the activity row`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    const command = 'git rev-parse --verify release-candidate';
    const output = 'fatal: Needed a single revision';
    const failed = { id: 'check', type: 'commandExecution', status: 'failed', exitCode: 128 };
    const detailsRef = { threadId: 'release', turnId: 'turn', itemId: failed.id };
    const items = [
      { id: 'question', type: 'userMessage', text: '请检查候选发布分支。' },
      { ...failed, commandPreview: command, detailsRef },
      { id: 'next', type: 'agentMessage', phase: 'commentary', text: '正在检查可用的发布分支。' },
    ];
    await page.route('**/process-history.json', route => route.fulfill({ json: {
      thread: { id: 'release', cwd: '', preview: '', updatedAt: 0, turns: [{ id: 'turn', status: 'inProgress', items }] },
      page: { hasMore: false },
    } }));
    await page.route('**/tool-details.json?*', route => route.fulfill({
      json: { item: { ...failed, command, aggregatedOutput: output } },
    }));
    await page.goto(`/e2e/process-history-harness.html?mode=${mode}`);
    const row = page.locator(mode === 'local' ? 'summary' : '.chat-activity').filter({ hasText: command }).last();
    await expect(row).toContainText('运行失败');
    await expect(page.getByLabel('查看报错详情', { exact: true })).toHaveCount(0);
    await expect(page.getByText('查看报错详情', { exact: true })).toHaveCount(0);
    await page.screenshot({ path: info.outputPath(`${platform}-command.png`) });
    await row.click();
    await expect(page.getByText(output, { exact: true })).toBeVisible();
    await expect(page.getByText(/退出码.*128/)).toBeVisible();
    await page.screenshot({ path: info.outputPath(`${platform}-details.png`) });
  });
}

const message = '当前模型繁忙，请换个模型重试。';
for (const mode of ['local', 'remote']) {
  for (const width of [760, 1280]) {
    test(`${mode} errors stay at the process boundary at ${width}px`, async ({ page }, info) => {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`/e2e/request-error-timeline-harness.html${mode === 'remote' ? '?remote' : ''}`);
      const error = page.getByText(message, { exact: true });
      await expect(error).toBeVisible();
      await expect(error).toHaveCount(1);
      expect(await error.evaluate(element => Boolean(element.closest('details, .chat-turn-summary')))).toBe(false);
      if (mode === 'remote') {
        expect(await error.evaluate(element => element.closest('.chat-entry-error')?.parentElement
          ?.classList.contains('chat-message-content'))).toBe(true);
      }
      const plan = mode === 'local' ? page.locator('summary').filter({ hasText: '任务计划' })
        : page.getByRole('button', { name: '查看任务计划', exact: true });
      await expect(plan).toBeVisible();
      expect((await error.boundingBox())!.y).toBeLessThan((await plan.boundingBox())!.y);
      await page.screenshot({ path: info.outputPath(`pc-${mode}-${width}-retrying-expanded.png`) });
      const collapse = mode === 'local'
        ? page.locator('summary[data-history-anchor]').first()
        : width > 860 ? page.getByRole('button', { name: /查看处理过程/ }).first()
          : page.getByRole('button', { name: '收起处理过程', exact: true });
      await collapse.click();
      await expect(error).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.screenshot({ path: info.outputPath(`pc-${mode}-${width}-retrying-collapsed.png`) });
      await page.getByRole('button', { name: '恢复连接', exact: true }).click();
      await expect(error).toHaveCount(1);
      await page.getByRole('button', { name: '重试失败', exact: true }).click();
      await expect(error).toHaveCount(2);
      expect((await error.last().boundingBox())!.y).toBeLessThan((await plan.boundingBox())!.y);
      await page.screenshot({ path: info.outputPath(`pc-${mode}-${width}-failed.png`) });
    });
  }
}
