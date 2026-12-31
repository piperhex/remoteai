import { expect, test, type Page } from '@playwright/test';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';
import { testText } from '../../../scripts/i18n-fixture.mjs';
import { proxyCapture } from './proxy-websocket-checks';

test.use({ launchOptions: testBrowserLaunchOptions({
  args: ['--blink-settings=caretBrowsingEnabled=true'],
  ignoreDefaultArgs: ['--hide-scrollbars'],
}) });

async function verifyProxyScroll(page: Page, name: string) {
  const width = page.viewportSize()!.width;
  const panel = page.locator('.proxy-settings-modal .ant-modal-body');
  await page.setViewportSize({ width, height: 1200 });
  await expect.poll(() => panel.evaluate(el => el.scrollHeight <= el.clientHeight)).toBe(true);
  const endpoint = panel.locator('.proxy-settings-endpoints code').first();
  await expect(endpoint).toBeVisible();
  expect(await endpoint.evaluate(el => {
    const range = document.createRange();
    range.selectNodeContents(el);
    return range.getClientRects().length;
  })).toBe(1);
  await page.setViewportSize({ width, height: 540 });
  await expect.poll(() => panel.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true);
  const track = await panel.evaluate(el => ({
    width: getComputedStyle(el, '::-webkit-scrollbar').width,
    color: getComputedStyle(el).scrollbarColor,
    reserved: el.offsetWidth - el.clientWidth,
    offset: el.closest('.ant-modal-content')!.getBoundingClientRect().right - el.getBoundingClientRect().right,
  }));
  expect(track.width).toBe('8px');
  expect(track.color).toBe('auto');
  expect(track.reserved).toBe(8);
  expect(Math.abs(track.offset)).toBeLessThanOrEqual(1);
  await panel.hover();
  await page.mouse.wheel(0, 1400);
  await expect.poll(() => panel.evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight)).toBeLessThan(2);
  await expect(panel.locator('.proxy-settings-content > :last-child')).toBeInViewport();
  await proxyCapture(page, name + '-scrolled');
}

for (const running of [true, false]) for (const dark of [false, true]) {
  const name = `external-${running ? 'running' : 'stopped'}-${dark ? 'dark' : 'light'}`;
  test(`WebSocket settings persist while the local proxy is ${name}`, async ({ page }) => {
    await page.addInitScript(({ running, dark }) => {
      localStorage.setItem('codex-switch:language', 'zh');
      localStorage.setItem('codex-switch:theme-mode', dark ? 'dark' : 'light');
      localStorage.setItem('codex-switch:global-font-size', dark ? '20' : '14');
      localStorage.setItem('codex-switch:local-proxy-port', '8080');
      localStorage.setItem('codex-switch:local-proxy-running', String(running));
      localStorage.setItem('codex-switch:websockets:agentHub', 'false');
    }, { running, dark });
    await page.setViewportSize(dark ? { width: 900, height: 780 } : { width: 1360, height: 900 });
    const open = async () => {
      await page.getByRole('button', { name: '账户管理', exact: true }).click();
      await page.getByRole('button', { name: '代理设置', exact: true }).click();
      await expect(page.locator('.proxy-settings-modal')).toBeVisible();
      await expect(page.locator('.proxy-settings-modal')).not.toHaveClass(/zoom-(enter|appear)/);
      await expect(page.locator('.proxy-settings-modal')).toHaveCSS('opacity', '1');
      await page.locator('.proxy-settings-modal').evaluate(async modal => {
        await Promise.allSettled(modal.getAnimations().map(animation => animation.finished));
      });
    };
    await page.goto('/');
    await open();
    const dialog = page.getByRole('dialog');
    const local = dialog.getByRole('switch', { name: testText('client.proxyWebSocket.local') });
    await expect(local).toBeEnabled();
    await expect(local).toBeInViewport();
    await expect(local).toBeChecked();
    await expect(dialog.getByLabel(testText('client.proxyWebSocket.idleDisconnect'))).toHaveCount(0);
    await local.click();
    await expect(local).not.toBeChecked();
    await expect(local).toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
    await expect(dialog.getByRole('switch', { name: testText('client.proxyWebSocket.agentHub') })).toHaveCount(0);
    await expect(dialog).toHaveCSS('transform', 'none');
    const reuse = dialog.getByRole('switch', { name: testText('client.proxyImageReuse.local') });
    await expect(reuse).toBeChecked();
    await expect(dialog.getByRole('switch', { name: testText('client.proxyImageReuse.agentHub') })).toHaveCount(0);
    await proxyCapture(page, name + '-off');
    await reuse.click();
    await expect(reuse).not.toBeChecked();
    await expect(local).not.toBeChecked();
    expect(await page.evaluate(() => localStorage.getItem('codex-switch:image-reuse:agentHub'))).toBeNull();
    await local.click();
    await expect(local).toBeChecked();
    expect(await page.evaluate(() => localStorage.getItem('codex-switch:websockets:agentHub'))).toBe('false');
    await page.reload();
    await open();
    await expect(local).toBeChecked();
    await expect(dialog).toHaveCSS('transform', 'none');
    await expect(reuse).not.toBeChecked();
    await proxyCapture(page, name + '-on');
    await reuse.click();
    await expect(reuse).toBeChecked();
    await verifyProxyScroll(page, name);
    await local.click();
    await expect(local).not.toBeChecked();
  });
}

test('WebSocket read and write failures preserve the other remote proxy and allow retry', async ({ page }) => {
  const failures = new Set(['proxy_websockets', 'set_proxy_websockets',
    'agent_hub_websocket_idle_minutes', 'set_agent_hub_websocket_idle_minutes']);
  await page.route('**/__codex_switch__/api/invoke', async route => {
    const { command, args } = route.request().postDataJSON();
    const respond = (result: unknown) => route.fulfill({ json: { ok: true, result } });
    if ((args?.scope === 'agentHub' || command.endsWith('websocket_idle_minutes')) && failures.delete(command)) {
      return route.fulfill({ json: { ok: false, error: 'fixture-host-private-data' } });
    }
    if (command === 'proxy_image_reuse') return respond(true);
    if (command === 'proxy_websockets') return respond(args.scope === 'local');
    if (command === 'agent_hub_websocket_idle_minutes') return respond(5);
    if (command === 'set_agent_hub_websocket_idle_minutes') return respond(args.minutes);
    if (command === 'set_proxy_websockets') return respond(args.enabled);
    if (command === 'list_accounts' || command === 'list_providers') return respond([]);
    return respond({ enabled: false, mode: 'sequential', accounts: [] });
  });
  await page.goto('/e2e/image-accounts-harness.html?remote');
  await page.getByRole('tab', { name: testText('client.proxyWebSocket.tab') }).click();
  const alert = page.getByRole('alert');
  const hub = page.getByRole('switch', { name: testText('client.proxyWebSocket.agentHub') });
  const local = page.getByRole('switch', { name: testText('client.proxyWebSocket.local') });
  await expect(alert).toContainText(testText('client.workspaceActions.couldNotLoadSettingsPleaseTryAgain'));
  await expect(hub).toBeDisabled();
  await expect(local).toBeChecked();
  await proxyCapture(page, 'remote-read-error');
  await alert.getByRole('button').click();
  await expect(hub).toBeEnabled();
  await hub.click();
  await expect(alert).toContainText(testText('client.configEditor.couldNotSavePleaseTryAgain'));
  await expect(hub).not.toBeChecked();
  await expect(local).toBeChecked();
  await expect(page.getByRole('dialog')).not.toContainText('fixture-host-private-data');
  await proxyCapture(page, 'remote-write-error');
  await hub.click();
  await expect(hub).toBeChecked();
  const idle = page.getByLabel(testText('client.proxyWebSocket.idleDisconnect'), { exact: true });
  await expect(alert).toContainText(testText('client.workspaceActions.couldNotLoadSettingsPleaseTryAgain'));
  await expect(idle).toBeDisabled();
  await alert.getByRole('button').click();
  await expect(idle).toHaveValue('5');
  await idle.fill('15');
  await idle.press('Enter');
  await expect(alert).toContainText(testText('client.configEditor.couldNotSavePleaseTryAgain'));
  await expect(idle).toHaveValue('5');
  await expect(page.getByRole('dialog')).not.toContainText('fixture-host-private-data');
  await proxyCapture(page, 'remote-idle-save-error');
  await idle.fill('15');
  await idle.press('Enter');
  await expect(idle).toBeEnabled();
  await expect(idle).toHaveValue('15');
  await expect(alert).toHaveCount(0);
});

test('WebSocket settings use bundled translations and the device fallback', async ({ page }) => {
  test.setTimeout(100_000);
  await page.route('**/__codex_switch__/api/invoke', async route => {
    const { command } = route.request().postDataJSON();
    let result: unknown = { enabled: false, mode: 'sequential', accounts: [] };
    if (command === 'proxy_image_reuse') result = true;
    if (command === 'proxy_websockets') result = true;
    if (command === 'agent_hub_websocket_idle_minutes') result = 5;
    if (command === 'list_accounts' || command === 'list_providers') result = [];
    await route.fulfill({ json: { ok: true, result } });
  });
  await page.setViewportSize({ width: 840, height: 730 });
  for (const language of ['zh', 'en', 'ru', 'ja', 'unknown']) {
    await page.goto('/e2e/image-accounts-harness.html?remote&language=' + language);
    const translated = (name: string) =>
      testText('client.proxyWebSocket.' + name, {}, language === 'unknown' ? 'zh' : language);
    await page.getByRole('tab', { name: translated('tab'), exact: true }).click();
    const modal = page.getByRole('dialog');
    const hub = modal.getByRole('switch', { name: translated('agentHub') });
    const local = modal.getByRole('switch', { name: translated('local') });
    await expect(hub).toBeEnabled();
    await expect(hub).toBeChecked();
    await expect(modal.getByLabel(translated('idleDisconnect'))).toHaveValue('5');
    await expect(modal).toContainText(translated('idleHint'));
    await expect(local).toBeChecked();
    const locale = language === 'unknown' ? 'zh' : language;
    await expect(modal).toContainText(testText('client.proxyImageReuse.description', {}, locale));
    const reuse = testText('client.proxyImageReuse.local', {}, locale);
    await expect(modal.getByRole('switch', { name: reuse })).toBeChecked();
    await expect(modal).toContainText(translated('description'));
    await expect(modal).toContainText(translated('restart'));
    await expect(modal).toContainText(translated('nextMessage'));
    await expect(local).toBeInViewport();
    await expect(modal).not.toContainText('client.proxyWebSocket');
    if (language !== 'unknown') await proxyCapture(page, 'remote-locale-' + language);
  }
});
