import { expect, test } from '@playwright/test';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';
import { assertSurfaceReadable } from './chat-surface-theme-checks';

test.use({ launchOptions: testBrowserLaunchOptions({ args: ['--blink-settings=caretBrowsingEnabled=true'] }) });

test('connection details stay responsive during live traffic updates and wrap within 400px', async ({ page }, info) => {
  await page.goto('/e2e/connection-details-harness.html');
  await page.getByRole('button', { name: '查看设备连接详情' }).click();
  const popup = page.locator('.ant-popover-inner');
  await expect(popup).toContainText('Pixel 9');
  await expect(popup).toContainText('P2P 直连');
  await expect(popup).toContainText('Relay 转发');
  await expect(popup).toContainText('48 MB / 1 GB');
  await expect(popup.locator('[data-state=connected]')).toHaveCount(2);
  const width = await popup.evaluate(node => node.getBoundingClientRect().width);
  expect(width).toBeLessThanOrEqual(400);
  await page.screenshot({ path: info.outputPath('connections.png'), caret: 'initial' });
  await page.getByRole('button', { name: '界面响应检查 0' }).click();
  await expect(page.getByRole('button', { name: '界面响应检查 1' })).toBeVisible();
  await page.getByRole('button', { name: '断开测试设备' }).click();
  await page.getByRole('button', { name: '查看设备连接详情' }).click();
  await expect(page.locator('.ant-popover-inner')).toContainText('暂无设备连接到这台电脑。');
});

for (const mode of ['light', 'dark']) for (const font of [14, 20]) {
  test(`dual transport recovery in ${mode} at ${font}`, async ({ page }, info) => {
    await page.setViewportSize({ width: 920, height: 820 });
    const state = `outage&${mode}${font > 14 ? '&large' : ''}`;
    await page.goto('/e2e/connection-details-harness.html?single&' + state);
    await page.getByRole('button', { name: '查看设备连接详情' }).click();
    const local = page.locator('.ant-popover-inner');
    await expect(local).toContainText('P2P 0/2');
    await expect(local.getByText('WebRTC / EasyTier', { exact: true })).toHaveCount(2);
    expect(await local.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath('local.png'), animations: 'disabled', caret: 'initial' });
    await page.goto('/e2e/chat-surface-theme-harness.html?mode=remote&' + state);
    await page.getByRole('button', { name: 'P2P · 连接体验' }).click();
    const remote = page.locator('.connection-health-direct');
    await expect(remote.locator('h3')).toContainText('0/2');
    await expect(remote.getByText('WebRTC / EasyTier', { exact: true })).toHaveCount(2);
    expect(await remote.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath('remote.png'), animations: 'disabled', caret: 'initial' });
  });

  test(`device paths fit and scroll in ${mode} at ${font}`, async ({ page }, info) => {
    await page.setViewportSize({ width: 920, height: 820 });
    for (const size of ['single', 'many']) {
      const state = size === 'single' ? 'dual' : 'retry';
      await page.goto(`/e2e/connection-details-harness.html?${mode}&${size}&${state}${font > 14 ? '&large' : ''}`);
      await page.getByRole('button', { name: '查看设备连接详情' }).click();
      const popup = page.locator('.ant-popover-inner');
      const list = popup.locator('div:has(> section)').filter({ has: page.getByText('P2P 1', { exact: true }) }).last();
      await expect(list).toBeVisible();
      await expect(list.locator('[data-mode=direct]').first()).toHaveText(size === 'single'
        ? 'P2P 直连 2/2' : 'P2P 直连 1/2');
      await assertSurfaceReadable(list.locator('[data-state] span, [data-mode=direct]'));
      await expect(list.locator('section').first()).toContainText('P2P 1WebRTC已连接18 ms');
      await expect(list.locator('section').first()).toContainText(size === 'single'
        ? 'P2P 2EasyTier已连接32 ms' : 'P2P 2EasyTier正在重新连接');
      await expect(list.locator('section').first()).toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
      const metrics = await list.evaluate(node => ({
        overflow: node.scrollHeight > node.clientHeight, fits: node.scrollWidth <= node.clientWidth,
        right: node.closest('.ant-popover-inner')!.getBoundingClientRect().right - node.getBoundingClientRect().right,
      }));
      expect(metrics.overflow).toBe(size === 'many');
      expect(metrics.fits).toBe(true);
      expect(Math.abs(metrics.right)).toBeLessThanOrEqual(1);
      if (size === 'many') {
        await list.hover();
        await page.mouse.wheel(0, 4000);
        await expect(list.locator('section').last()).toBeInViewport();
      }
      await page.screenshot({ path: info.outputPath(state + '.png'), animations: 'disabled', caret: 'initial' });
    }
  });
}
