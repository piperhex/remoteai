import { expect, test, type Page } from '@playwright/test';
import { localBackend, nativeShell } from './cli-gui-support';
import { DEMO_ACCOUNTS } from '../src/demo';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';
import { waitForPicker } from '../../../shared/testing/phonePicker.mts';

test.use({ launchOptions: testBrowserLaunchOptions({
  args: ['--enable-caret-browsing', '--blink-settings=caretBrowsingEnabled=true'],
  ignoreDefaultArgs: ['--hide-scrollbars'],
}) });

async function dashboard(page: Page, hosted: boolean) {
  if (hosted) {
    await page.route('**/index.html?localAgent*', async route => {
      const response = await route.fetch();
      const body = (await response.text()).replace('<head>',
        '<head><meta name="codex-switch-runtime" content="hosted">');
      await route.fulfill({ response, body });
    });
  } else await nativeShell(page);
  await localBackend(page);
  await page.routeWebSocket('wss://fixture.test/**', () => {});
  let enabled = true;
  const identity = { userId: 'owner', baseUrl: 'https://fixture.test' };
  await page.route('**/__codex_switch__/api/invoke', async route => {
    const { command, args = {} } = route.request().postDataJSON();
    const respond = (result: unknown) => route.fulfill({ json: { ok: true, result } });
    if (command === 'get_cloud_auth_state') return respond({ ...identity, enabled: true, authenticated: true });
    if (command === 'get_app_info') return respond({ version: 'test', codexHome: 'C:/fixture' });
    if (command === 'get_app_settings') return respond({ language: 'zh', privacyMode: true });
    if (command === 'cloud_pull_totp') return respond({ modifiedAt: null });
    if (command === 'cloud_lounge_ticket') return respond({ ticket: 'fixture-ticket' });
    if (command === 'agent_hub_local_agents') {
      if (typeof args.enabled === 'boolean') enabled = args.enabled;
      return respond(enabled);
    }
    if (command === 'codex_gui_account_selection') return respond({ kind: 'account', id: DEMO_ACCOUNTS[0].id });
    if (command === 'list_accounts') return respond([DEMO_ACCOUNTS[0]]);
    if (command === 'codex_gui_auto_switch_settings') return respond({ enabled: false,
      minimumRemainingPercent: 0, mode: 'sequential', fallbackProviderId: null, accounts: [] });
    if (command === 'codex_gui_devices') return respond({
      identity, currentDeviceId: 'local', currentDeviceName: 'Desktop', currentDevicePlatform: 'windows',
      currentDeviceIpAddress: '192.168.1.10', devices: [
        { deviceId: 'office', name: 'Office PC', platform: 'windows', ipAddress: '192.168.1.11',
          online: true, capabilities: ['remote-command'] },
        { deviceId: 'home', name: 'Mac mini', platform: 'macos', ipAddress: '192.168.1.12', online: true },
        { deviceId: 'laptop', name: 'Laptop', platform: 'linux', online: false },
      ],
    });
    if (command.startsWith('list_') || command.startsWith('fetch_cloud_')) return respond([]);
    if (command.startsWith('codex_gui_') || command === 'cli_gui_request') return route.fallback();
    return respond(null);
  });
}

for (const hosted of [false, true]) {
  const name = hosted ? 'hosted' : 'desktop';
  test(`local agent in the ${name} dashboard`, async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1440, height: 940 });
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await dashboard(page, hosted);
    const capture = (state: string) => page.screenshot({ animations: 'disabled', caret: 'initial',
      path: `../../.codex-tmp/local-agent/screenshots/${name}-dashboard-${state}.png` });
    await page.goto('/index.html?localAgent', { waitUntil: 'domcontentloaded' });
    const nav = page.locator('.app-sidebar').getByRole('button', { name: 'Agent Hub', exact: true });
    await nav.click({ timeout: 60_000 });
    const picker = page.getByRole('button', { name: '切换主机：本地', exact: true });
    await expect(picker).toBeVisible({ timeout: 25_000 });
    await expect(page.getByRole('button', { name: /GPT-6/i }).first()).toBeVisible({ timeout: 15_000 });
    await picker.click();
    const local = page.getByRole('menuitemradio', { name: /^本地/ });
    await waitForPicker(local);
    await expect(page.locator('[data-agent-for=""]')).toHaveText('本地');
    await expect(page.locator('[data-agent-for="office"]')).toHaveText('本地');
    await expect(page.getByRole('menuitemradio', { name: /Laptop/ })).toContainText('离线');
    await capture('default');
    await local.click();
    await expect(page.getByRole('menu', { name: '主机列表' })).toBeHidden();
    await expect(page.getByRole('menu', { name: '选择运行 Agent 的电脑' })).toHaveCount(0);
    await page.getByRole('button', { name: /^切换 GUI 账户：/ }).click();
    await page.getByRole('button', { name: 'Agent Hub 设置', exact: true }).click();
    await page.getByRole('tab', { name: '消息发送', exact: true }).click();
    const toggle = page.getByRole('switch', { name: '在本地使用其他电脑的 Agent' });
    await expect(toggle).toBeChecked();
    await capture('settings');
    await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click();
    await picker.click();
    const entry = page.getByRole('menuitem', { name: /^本地/ });
    await waitForPicker(entry);
    await capture('entry');
    await entry.click();
    await waitForPicker(page.getByRole('menuitemradio', { name: /Office PC/ }));
    await expect(page.getByRole('menuitemradio', { name: /Laptop/ })).toBeDisabled();
    await capture('submenu');
    expect(errors).toEqual([]);
  });
}
