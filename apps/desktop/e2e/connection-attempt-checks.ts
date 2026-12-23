import { expect, type Locator, type Page, type TestInfo } from '@playwright/test';

const transparent = 'rgba(0, 0, 0, 0)';

export async function checkComposer(input: Locator, info: TestInfo, name: string) {
  await expect(input).toBeEditable();
  await input.fill('检查输入光标');
  await input.press('ArrowLeft');
  await expect(input).toBeFocused();
  await expect(input).not.toHaveCSS('caret-color', transparent);
  await input.page().screenshot({ path: info.outputPath(name + '.png'), animations: 'disabled', caret: 'initial',
    style: 'textarea, [contenteditable] { caret-animation: manual; }' });
}

export async function checkConnectionAttempts(page: Page, info: TestInfo) {
  const status = page.locator('.gui-remote-workspace:visible .chat-connection-status');
  await expect(status).toContainText('P2P 2/2', { timeout: 30_000 });
  await page.screenshot({ path: info.outputPath('dual-header.png'), caret: 'initial' });
  await status.click();
  const sheet = page.locator('.connection-health-sheet');
  const entry = sheet.getByRole('button', { name: 'Relay 和 P2P 尝试日志' });
  await expect(sheet).toBeVisible();
  await expect(sheet).not.toHaveClass(/ant-zoom/);
  await expect(sheet).toHaveCSS('opacity', '1');
  await expect(sheet.locator('.connection-health-path-title').last()).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: info.outputPath('overview.png'), animations: 'disabled', caret: 'initial' });
  await expect(entry).toBeVisible();
  await entry.scrollIntoViewIfNeeded();
  const capture = (name: string) => page.screenshot({
    path: info.outputPath(name + '.png'), animations: 'disabled', caret: 'initial',
  });
  await expect(entry).toHaveCSS('caret-color', transparent);
  const transport = sheet.locator('.connection-health-direct h3 .connection-health-transport');
  await expect(transport).toHaveText('2/2');
  const paths = sheet.locator('.connection-health-path');
  await expect(paths.locator('.connection-health-transport')).toHaveText(['WebRTC', 'WebRTC']);
  await expect(paths.locator('.connection-health-path-rtt')).toHaveText([/^\d+ ms$/, /^\d+ ms$/]);
  await expect(paths.locator('dd')).toHaveCount(4);
  await expect(transport).toHaveCSS('caret-color', transparent);
  await sheet.locator('.connection-health-direct').evaluate(node => node.scrollIntoView({ block: 'center' }));
  await capture('health');
  await entry.click();
  const log = sheet.getByRole('region', { name: '连接尝试日志' });
  await checkAttemptRows(log, info);
  await capture('all');
  await log.hover();
  await page.mouse.wheel(0, 4000);
  await expect(log.locator('li').last()).toBeInViewport({ ratio: 1 });
  await capture('last');
  await sheet.getByRole('button', { name: 'Relay', exact: true }).click();
  await expect(log.locator('[data-path=direct]')).toHaveCount(0);
  await expect(log).toContainText('开始连接中转服务器');
  await capture('relay');
  await sheet.getByRole('button', { name: 'P2P', exact: true }).click();
  await expect(log.locator('[data-path=relay]')).toHaveCount(0);
  await expect(log).toContainText('开始尝试直连');
  await capture('p2p');
  await sheet.getByRole('button', { name: '返回上一层' }).click();
  await expect(entry).toBeFocused();
  await sheet.getByRole('button', { name: '关闭', exact: true }).click();
  await expect(sheet).toBeHidden();
  await checkComposer(page.getByRole('textbox', { name: '聊天消息', exact: true }), info, 'composer');
}

async function checkAttemptRows(log: Locator, info: TestInfo) {
  await expect(log).toContainText('wss://fixture.test:443');
  await expect(log).toContainText('已切换到此线路');
  const selected = log.locator('[data-path=direct]').filter({ hasText: '已切换到此线路' });
  await expect(selected.locator('.connection-attempt-path')).toHaveText('P2P · WebRTC');
  await expect(log.locator('[data-path=relay] .connection-attempt-path').first()).toHaveText('Relay · WebSocket');
  await expect(selected.locator('dd')).toHaveCount(2);
  const address = selected.locator('dd').first();
  await expect(address).toContainText('UDP');
  await expect(address).toHaveCSS('caret-color', transparent);
  await expect(address).toHaveCSS('user-select', 'text');
  await address.selectText();
  expect(await address.evaluate(() => window.getSelection()?.toString())).toBe(await address.textContent());
  await address.evaluate(() => window.getSelection()?.removeAllRanges());
  await expect(log).toContainText('电脑候选地址');
  await expect(log).toContainText('本机候选地址');
  await expect(log.locator('time').first()).toHaveText(/^\d\d:\d\d:\d\d\.\d{3}$/);
  expect(await log.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  const fonts = await log.evaluate(node => ({
    body: getComputedStyle(node).fontSize, message: getComputedStyle(node.querySelector('strong')!).fontSize,
    filter: getComputedStyle(node.parentElement!.querySelector('button')!).fontSize,
  }));
  expect(fonts.body).toBe(fonts.message);
  expect(fonts.filter).toBe(fonts.body);
  if (info.title.endsWith('14')) expect(fonts.body).toBe('12px');
  else expect(parseFloat(fonts.body)).toBeGreaterThan(12);
}
