import { expect, test } from '@playwright/test';
import { testText } from '../../../scripts/i18n-fixture.mjs';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';

test.use({ launchOptions: testBrowserLaunchOptions({ args: ['--blink-settings=caretBrowsingEnabled=true'] }) });

const CONTINUE_MESSAGE = '请继续完成刚才中断的任务。';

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
];

for (const remote of [false, true]) for (const { width, legacy } of interruptionCases) {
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
    await page.goto(`/e2e/turn-retry-harness.html?${query}`);
    await expect(page.locator('main')).toHaveCSS('width', `${width}px`);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    const alert = page.getByText(notice, { exact: true }).first();
    await expect(alert).toBeVisible();
    expect(await alert.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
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
    if (!legacy) await capture('interrupted');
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
      await expect(page.getByRole('dialog')).toHaveCSS('transform', 'none');
      await expect(panel.getByRole('button', { name: testText('client.chat.copyErrorDetails') })).toBeVisible();
    } else {
      const content = page.locator('[data-request-error] details pre').locator('..');
      await expect(content).toHaveText(reason);
    }
    await expect(page.locator('body')).not.toContainText('client.proxyWebSocket.interrupted');
    await capture(legacy ? 'legacy' : 'details');
    await expect(page.getByLabel('发送次数')).toHaveText('0');
  });
}
