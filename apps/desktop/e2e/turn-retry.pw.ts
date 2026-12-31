import { expect, test, type Locator } from '@playwright/test';
import { testText } from '../../../scripts/i18n-fixture.mjs';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';

test.use({ launchOptions: testBrowserLaunchOptions({ args: ['--blink-settings=caretBrowsingEnabled=true'] }) });

const CONTINUE_MESSAGE = '请继续完成刚才中断的任务。';

for (const remote of [false, true]) {
  const mode = remote ? 'remote' : 'local';
  for (const dark of [false, true]) {
    test(`host connection retry controls ${mode} ${dark ? 'dark' : 'light'}`, async ({ page }) => {
      const font = dark ? 20 : 14;
      await page.setViewportSize({ width: 1200, height: 720 });
      await page.addInitScript(size => localStorage.setItem('codex-switch:global-font-size', String(size)), font);
      const query = new URLSearchParams({ interrupted: '', automatic: '', panelWidth: '720' });
      if (remote) { query.set('remote', ''); query.set('desktop', ''); }
      if (dark) query.set('dark', '');
      await page.goto(`/e2e/turn-retry-harness.html?${query}`);
      const row = page.locator('[data-interrupted]');
      const stop = row.getByRole('button', { name: testText('client.composer.stopAutomaticRetries') });
      const retry = row.getByRole('button', { name: /^重试\s*\d+/ });
      await expect(stop).toBeEnabled();
      await expect(retry).toBeEnabled();
      await expect(row.getByRole('status')).toHaveText(testText('client.chat.connectionInterruptedCodexIsRetrying'));
      await expect(row.locator('time')).toHaveText('23:02:41');
      expect(await row.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
      const output = `desktop-${mode}-${dark ? 'dark' : 'light'}-${font}-720-automatic.png`;
      await page.screenshot({ path: `../../.codex-tmp/proxy-websockets/${output}`, caret: 'initial' });
      await stop.click();
      await expect(stop).toHaveCount(0);
      await expect(row.getByRole('button', { name: '重试', exact: true })).toBeEnabled();
      await expect(page.getByLabel('发送次数')).toHaveText('0');
      await page.reload();
      await retry.click();
      await expect(page.getByText('已继续检查项目。')).toBeVisible();
      await expect(stop).toHaveCount(0);
      await expect(page.getByLabel('发送次数')).toHaveText('1');
    });
  }
}

for (const remote of [false, true]) {
  for (const width of [390, 1280]) {
    test(`retries a failed conversation on ${remote ? 'remote' : 'local'} at ${width}px`, async ({ page }, info) => {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`/e2e/turn-retry-harness.html${remote ? '?remote' : ''}`);
      const retry = page.getByRole('button', { name: '重试', exact: true });
      await expect(retry).toHaveCount(1);
      await expect(retry).toBeVisible();
      await expect(page.getByText('本次回复遇到问题，已中断。', { exact: true })).toBeVisible();
      await expect(page.locator('body')).not.toContainText('HTTP 502 Bad Gateway');
      await page.getByLabel('消息草稿').fill('保留这份草稿');
      await page.getByLabel('暂不可用').check();
      await expect(retry).toBeDisabled();
      await page.getByLabel('暂不可用').uncheck();
      await expect(retry).toBeEnabled();
      const details = remote ? page.getByText('查看报错详情', { exact: true })
        : page.locator('summary[aria-label="查看报错详情"]');
      const linkBounds = (await details.boundingBox())!;
      const retryBounds = (await retry.boundingBox())!;
      expect(retryBounds.x - linkBounds.x - linkBounds.width).toBeGreaterThanOrEqual(0);
      expect(retryBounds.x - linkBounds.x - linkBounds.width).toBeLessThanOrEqual(6);
      expect(Math.abs(retryBounds.y + retryBounds.height / 2 - linkBounds.y - linkBounds.height / 2)).toBeLessThan(3);
      expect(retryBounds.height).toBeLessThanOrEqual(24);
      await expect(retry).toHaveCSS('padding', '2px');
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.screenshot({ path: info.outputPath('retry-button.png') });
      await retry.click();
      const pending = page.getByRole('button', { name: '正在重试…', exact: true });
      await expect(pending).toBeDisabled();
      if (!remote) await expect(page.locator('[data-request-error] > details')).not.toHaveAttribute('open');
      await expect(page.getByLabel('发送次数')).toHaveText('1');
      await expect(retry).toBeEnabled();
      await retry.click();
      await expect(page.getByText('已继续检查项目。')).toBeVisible();
      await expect(page.getByText(CONTINUE_MESSAGE, { exact: true })).toHaveCount(0);
      await expect(page.getByLabel('发送次数')).toHaveText('2');
      await expect(retry).toHaveCount(0);
      await expect(page.getByLabel('消息草稿')).toHaveValue('保留这份草稿');
    });
  }
}

const interruptionCases = [
  { width: 990 }, { width: 870 }, { width: 720 }, { width: 990, legacy: true },
  { width: 1200, legacy: true, continued: true },
];

async function checkInterruptionLayout(row: Locator, content: Locator, remote: boolean, continued: boolean) {
  const summary = remote ? row : row.locator('summary');
  const bounds = (await content.boundingBox())!;
  const summaryBounds = (await summary.boundingBox())!;
  expect(summaryBounds.x).toBeCloseTo(bounds.x, 0);
  const retry = row.getByRole('button', { name: '重试', exact: true });
  await expect(retry).toHaveCount(continued ? 0 : 1);
  const right = continued || remote ? summaryBounds : (await retry.boundingBox())!;
  expect(right.x + right.width).toBeCloseTo(bounds.x + bounds.width, 0);
  const text = await row.getByRole('status').evaluate(element => {
    const range = document.createRange();
    range.selectNodeContents(element);
    const lines = range.getClientRects();
    return { center: lines[0].top + lines[0].height / 2, lines: lines.length,
      fits: element.scrollWidth <= element.clientWidth };
  });
  expect(text.fits).toBe(true);
  if (continued) expect(text.lines).toBe(1);
  for (const control of await row.locator('time, button').all()) {
    const box = (await control.boundingBox())!;
    expect(Math.abs(box.y + box.height / 2 - text.center)).toBeLessThan(3);
  }
}

for (const remote of [false, true]) for (const { width, legacy, continued } of interruptionCases) {
  const dark = width !== 990;
  const mode = remote ? 'remote' : 'local';
  const style = dark ? 'dark' : 'light';
  const font = dark ? 20 : 14;
  const scenario = legacy ? 'legacy interruption' : 'service restart';
  test(`WebSocket ${scenario} on ${mode} desktop in ${style} at ${width}px does not replay`, async ({ page }) => {
    const notice = testText('client.proxyWebSocket.interrupted');
    const reason = testText(legacy ? 'client.proxyWebSocket.unknownReason' : 'client.proxyWebSocket.serviceRestart');
    // The desktop window is at least 1200px wide. Its conversation pane can be narrower.
    await page.setViewportSize({ width: dark ? 1200 : 1370, height: 720 });
    await page.addInitScript(size => localStorage.setItem('codex-switch:global-font-size', String(size)), font);
    const query = new URLSearchParams({ interrupted: '', panelWidth: String(width) });
    if (remote) { query.set('remote', ''); query.set('desktop', ''); }
    if (dark) query.set('dark', '');
    if (legacy) query.set('legacy', '');
    if (continued) query.set('continued', '');
    await page.goto(`/e2e/turn-retry-harness.html?${query}`);
    await expect(page.locator('main')).toHaveCSS('width', `${width}px`);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    const alert = page.getByText(notice, { exact: true }).first();
    await expect(alert).toBeVisible();
    const row = page.locator('[data-interrupted]');
    await expect(row.locator('time')).toHaveText('23:02:41');
    const content = page.locator(remote ? '.chat-entry-error' : '[data-turn-id="failed"]');
    await checkInterruptionLayout(row, content, remote, Boolean(continued));
    if (continued) await expect(page.getByText('已继续检查项目。')).toBeVisible();
    await expect(page.getByText(reason, { exact: true })).toHaveCount(0);
    await expect(page.getByLabel('发送次数')).toHaveText('0');
    await expect(page.locator('body')).not.toContainText('client.proxyWebSocket.interrupted');
    const capture = (state: string) => page.screenshot({
      path: `../../.codex-tmp/proxy-websockets/desktop-${mode}-${style}-${font}-${width}-${state}.png`,
      animations: 'disabled', caret: 'initial',
    });
    const draft = page.getByLabel('消息草稿');
    await draft.fill('检查连接');
    await draft.press('ArrowLeft');
    await expect(draft).not.toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
    if (!legacy || continued) await capture('interrupted');
    const details = remote ? page.getByRole('button', { name: '查看报错详情' })
      : page.locator('summary[aria-label="查看报错详情"]');
    await expect(details).toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
    await details.click();
    const panel = page.locator(remote ? '.chat-detail-stack' : '[data-request-error] details pre');
    await expect(panel).toBeVisible();
    await expect(panel).toContainText(reason);
    await expect(panel).not.toContainText(notice);
    expect(await panel.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    await expect(panel).toBeInViewport();
    if (remote) {
      const dialog = page.getByRole('dialog');
      await expect(dialog).not.toHaveClass(/(?:zoom|fade)-(?:enter|appear)/);
      await expect(dialog).toHaveCSS('opacity', '1');
      await expect(dialog).toHaveCSS('transform', 'none');
      await expect(panel.getByRole('button', { name: testText('client.chat.copyErrorDetails') })).toBeVisible();
    } else {
      const content = page.locator('[data-request-error] details pre').locator('..');
      await expect(content).toHaveText(reason);
    }
    await expect(page.locator('body')).not.toContainText('client.proxyWebSocket.interrupted');
    await capture(legacy && !continued ? 'legacy' : 'details');
    await expect(page.getByLabel('发送次数')).toHaveText('0');
  });
}
