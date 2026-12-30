import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { test, expect, type Page } from '@playwright/test';
import { WebSocketServer } from 'ws';
import { ChatSessionsFixture } from '../../../shared/testing/chatSessions.mjs';
import { checkAgentHubConfig, configViews } from '../../../shared/testing/agentHubConfig.mts';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';
import { checkSkinGallery, selectedSkin } from './agent-hub-skin-checks';
import { checkLocalAgent, checkLocalAgentMenu } from './local-agent-checks';
import { checkProjectComputer } from './project-computer-checks';
import { checkSettingsSearch, openDashboard } from './settings-search-checks';
import './chat-harness-types';
import type {} from './remote-gui-native-fixture';

let server: WebSocketServer;
let endpoint: string;

test.beforeEach(async ({ context }) => {
  // The browser harness uses the shared browser cipher and Chromium RTC in place of native IPC.
  await context.route('**/src/remoteChat/sessionCipher.ts*', route => route.fulfill({
    contentType: 'application/javascript', body: 'export const desktopSessionCrypto = {};',
  }));
  await context.route('**/src/nativeRtc/connection.ts*', route => route.fulfill({
    contentType: 'application/javascript',
    body: 'export const createNativeRtcConnection = configuration => new RTCPeerConnection(configuration);',
  }));
  const sessions = new ChatSessionsFixture();
  server = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await once(server, 'listening');
  endpoint = `ws://127.0.0.1:${(server.address() as AddressInfo).port}`;
  server.on('connection', socket => {
    let joined = false;
    socket.on('message', raw => {
      const frame = JSON.parse(raw.toString());
      if (joined) { sessions.route(socket, frame); return; }
      joined = true;
      sessions.join(socket, { role: frame.role, deviceId: frame.deviceId, ownerId: 'owner',
        expiresAt: Date.now() + 300_000 }, frame, []);
    });
    socket.on('close', () => sessions.disconnect(socket));
  });
});

test.afterEach(async () => {
  for (const socket of server.clients) socket.terminate();
  await new Promise<void>(resolve => server.close(() => resolve()));
});

async function chooseHost(page: Page, name: string) {
  await page.getByRole('button', { name: /^切换主机：/ }).click();
  await page.getByRole('menuitemradio', { name: new RegExp(name) }).click();
}

async function openSettings(page: Page, onMenuOpen?: () => Promise<unknown>) {
  await page.getByRole('button', { name: /^切换 GUI 账户：/ }).click();
  await expect(page.getByRole('button', { name: '刷新账户列表', exact: true })).toHaveCount(0);
  const settings = page.getByRole('button', { name: 'Agent Hub 设置', exact: true });
  if (onMenuOpen) {
    await expect(settings).toHaveText('设置');
    await settings.click({ trial: true });
    await onMenuOpen();
  }
  await settings.click();
  await expect(page.getByRole('switch', { name: '自动切换账号', exact: true })).toBeVisible();
}

const dialog = (page: Page) => page.getByRole('dialog', { name: /Agent Hub 设置/ });
const closeSettings = (page: Page) => dialog(page).getByRole('button', { name: 'Close', exact: true }).click();

async function verifyBounds(page: Page) {
  await expect(dialog(page)).toBeVisible();
  await expect(dialog(page)).not.toHaveClass(/zoom-(appear|enter)/);
  const bounds = (await dialog(page).boundingBox())!;
  expect(bounds.x).toBeGreaterThanOrEqual(0);
  expect(bounds.y).toBeGreaterThanOrEqual(0);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  expect(bounds.y + bounds.height).toBeLessThanOrEqual(page.viewportSize()!.height);
  expect(await dialog(page).evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
}

async function selectImageModels(page: Page, host: Page, screenshot: string) {
  const imageTab = dialog(page).getByRole('tab', { name: '图像设置', exact: true });
  const input = dialog(page).getByRole('button', { name: '图片输入', exact: true });
  const provider = dialog(page).getByRole('button', { name: /Creative API/ });
  const model = (name: string) => dialog(page).getByRole('radio', { name, exact: true });
  await imageTab.click();
  await provider.click();
  await model('image-v3').click();
  await expect(model('image-v3')).toBeChecked();
  await input.click();
  await provider.click();
  await expect(model('image-v3')).toHaveCount(0);
  await model('vision-pro').click();
  await expect(model('vision-pro')).toBeChecked();
  await verifyBounds(page);
  await page.screenshot({ path: screenshot, animations: 'disabled' });
  await expect.poll(() => host.evaluate(() => window.chatTest.demoState().operations
    .filter(op => String(op.operation).startsWith('guiImage') && String(op.operation).endsWith('Write'))
    .map(op => [op.operation, op.selection]))).toEqual([
    ['guiImageAccountWrite', { kind: 'provider', id: 'creative', model: 'image-v3' }],
    ['guiImageInputAccountWrite', { kind: 'provider', id: 'creative', model: 'vision-pro' }],
  ]);
  return { imageTab, input, provider, model };
}

const caretTest = test.extend({ launchOptions: testBrowserLaunchOptions({
  args: ['--enable-caret-browsing', '--blink-settings=caretBrowsingEnabled=true'],
  ignoreDefaultArgs: ['--hide-scrollbars'],
}) });

const customAccent = '#7861d9';

async function expectHostUnchanged(host: Page) {
  expect(await host.evaluate(() => window.chatTest.demoState().operations
    .filter(op => /skin|theme|Write$/i.test(String(op.operation))))).toEqual([]);
  expect(await host.evaluate(() => ['codex-switch:gui-theme', 'codex-switch:gui-skin']
    .map(key => localStorage.getItem(key)))).toEqual([null, null]);
}

async function chooseAccent(page: Page) {
  await dialog(page).getByRole('switch', { name: '跟随应用主题色' }).click();
  await dialog(page).locator('.ant-color-picker-trigger').click();
  const input = page.locator('.ant-color-picker-hex-input input');
  await input.fill(customAccent.slice(1));
  await dialog(page).getByRole('heading', { name: '主题色', exact: true }).click();
  await expect(input).toBeHidden();
  await expect(page.locator('html')).toHaveCSS('--green', customAccent);
}

const settingsViews = [
  { width: 1440, font: 14, mode: 'light', blocked: false },
  { width: 960, font: 20, mode: 'dark', blocked: true },
] as const;

const appearanceTest = caretTest.extend<{ host: Page }>({
  host: async ({ browser }, use) => {
    // Give the connected PC its own browser storage, like a separate installation.
    const host = await browser.newPage();
    await use(host);
    await host.close();
  },
});

type AppearanceView = { width: number; height: number; font: number; blocked: boolean };

async function connectRemoteWorkspace(page: Page, host: Page, blocked: boolean) {
  await openDashboard(page, endpoint, host, blocked);
  await page.getByRole('button', { name: /^切换 GUI 账户：/ }).click();
  await page.getByRole('button', { name: '切换设备', exact: true }).click();
  await page.getByRole('region', { name: '设备列表' }).getByRole('button', { name: /Office PC/ }).click();
  const workspace = page.locator('.gui-remote-workspace:visible');
  await expect(workspace.locator('.chat-connection-status'))
    .toContainText(blocked ? 'Relay' : 'P2P', { timeout: 25_000 });
  return workspace;
}

async function openRemoteSettings(page: Page, host: Page, view: AppearanceView) {
  await page.setViewportSize({ width: view.width, height: view.height });
  await page.addInitScript(font => {
    localStorage.setItem('codex-switch:global-font-size', String(font));
  }, view.font);
  const workspace = await connectRemoteWorkspace(page, host, view.blocked);
  await openSettings(page);
  return workspace;
}

appearanceTest('remote appearance tabs fit the smallest desktop window at 24px', async ({ page, host }) => {
  appearanceTest.setTimeout(150_000);
  await openRemoteSettings(page, host, { width: 1200, height: 680, font: 24, blocked: false });
  await verifyBounds(page);
  const tabs = dialog(page).getByRole('tab');
  await expect(tabs.first()).toBeInViewport({ ratio: 0.98 });
  await expect(tabs.last()).toBeInViewport({ ratio: 0.98 });
  for (const name of ['主题', '皮肤']) {
    const tab = dialog(page).getByRole('tab', { name, exact: true });
    await expect(tab).toBeInViewport({ ratio: 0.98 });
    await tab.click();
    await expect(tab).toHaveAttribute('aria-selected', 'true');
  }
  await expectHostUnchanged(host);
  expect(await page.pageErrors()).toEqual([]);
});

for (const scenario of [
  ...settingsViews,
  { width: 1440, font: 20, mode: 'light', blocked: true },
  { width: 960, font: 14, mode: 'dark', blocked: false },
] as const) {
  const view = `${scenario.width}px ${scenario.font}px ${scenario.mode}`;
  appearanceTest(`remote appearance is shared with the local workspace at ${view}`, async ({ page, host }, info) => {
    appearanceTest.setTimeout(150_000);
    const workspace = await openRemoteSettings(page, host, { ...scenario, height: scenario.width < 1000 ? 768 : 900 });
    const capture = (name: string) => page.screenshot({ path: info.outputPath(`desktop-${name}.png`),
      animations: 'disabled', caret: 'initial' });
    const appearance = dialog(page).getByRole('tab', { name: '主题', exact: true });
    await appearance.click();
    await expect(appearance).toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
    const mode = scenario.mode === 'light' ? '浅色' : '深色';
    await dialog(page).getByText(mode, { exact: true }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', scenario.mode);
    if (scenario.font === 20) await chooseAccent(page);
    await verifyBounds(page);
    await capture('remote-theme');
    await checkSkinGallery(dialog(page), capture, 'remote');
    await verifyBounds(page);
    await expect(workspace).toHaveCSS('--gui-skin-overlay', '75%');
    await closeSettings(page);
    await expect(workspace).toHaveCSS('--gui-skin-image', new RegExp(selectedSkin));
    await capture('remote-chat');
    await openSettings(page, () => capture('remote-menu'));
    await appearance.click();
    await expect(dialog(page).getByRole('radio', { name: mode, exact: true })).toBeChecked();
    await closeSettings(page);
    await expectHostUnchanged(host);
    await chooseHost(page, '本地');
    const local = page.locator('[data-dream-skin="true"]:visible');
    await expect(local).toHaveCSS('--gui-skin-overlay', '75%');
    await openSettings(page);
    await appearance.click();
    await expect(dialog(page).getByRole('radio', { name: mode, exact: true })).toBeChecked();
    if (scenario.font === 20) await expect(page.locator('html')).toHaveCSS('--green', customAccent);
    await capture('local-theme');
    await checkSkinGallery(dialog(page), capture, 'local');
    await verifyBounds(page);
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-theme', scenario.mode, { timeout: 25_000 });
    if (scenario.font === 20) await expect(page.locator('html')).toHaveCSS('--green', customAccent);
    await expect(local).toHaveCSS('--gui-skin-image', new RegExp(selectedSkin));
    await expect(local).toHaveCSS('--gui-skin-overlay', '75%');
    expect(await page.pageErrors()).toEqual([]);
  });
}

for (const scenario of settingsViews) {
  const view = `${scenario.width}px ${scenario.font}px ${scenario.mode}`;
  caretTest(`remote settings persist on the selected computer at ${view}`,
    async ({ context, page }, info) => {
      caretTest.setTimeout(90_000);
      const errors: string[] = [];
      page.on('pageerror', error => errors.push(error.message));
      const hosts = await Promise.all(['computer-one', 'computer-two'].map(async device => {
        const host = await context.newPage();
        await host.goto(`/e2e/chat-harness.html?role=desktop&demo&device=${device}&blocked=${scenario.blocked}`
          + `&socket=${encodeURIComponent(endpoint)}`);
        await expect(host.locator('#status')).toHaveText('registered');
        return host;
      }));
      await page.setViewportSize({ width: scenario.width, height: 900 });
      await page.goto(`/e2e/remote-gui-harness.html?settings&font=${scenario.font}`
        + `${scenario.mode === 'dark' ? '&dark' : ''}&socket=${encodeURIComponent(endpoint)}`);
      await openSettings(page);
      const localTitleSize = await dialog(page).locator('.ant-modal-title').evaluate(node =>
        getComputedStyle(node).fontSize);
      const localNavigationSize = await dialog(page).getByRole('tab', { name: '界面', exact: true })
        .locator('span').first().evaluate(node => getComputedStyle(node).fontSize);
      await page.screenshot({ path: info.outputPath('desktop-local-settings-accounts.png'), animations: 'disabled' });
      await closeSettings(page);
      await chooseHost(page, 'Office PC');
      await expect(page.locator('.gui-remote-workspace:visible .chat-connection-status'))
        .toContainText(scenario.blocked ? 'Relay' : 'P2P', { timeout: 20_000 });
      const navigation = page.getByRole('navigation', { name: 'Agent Hub 导航' });
      await expect(navigation.getByRole('button')).toHaveText(['新对话', '对话同步']);
      await expect(page.locator('.chat-header').getByRole('button', { name: 'Agent Hub 设置' })).toHaveCount(0);
      await navigation.getByRole('button', { name: '对话同步' }).click();
      await expect(navigation.getByRole('button', { name: '对话同步' })).toHaveAttribute('aria-current', 'page');
      await expect(page.getByRole('region', { name: '对话同步', exact: true })).toBeVisible();
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await page.getByRole('button', { name: '展开项目: F:/projects/remoteai', exact: true }).click();
      await expect(page.getByText('排查项目中的登录问题', { exact: true })).toBeVisible();
      await page.screenshot({ path: info.outputPath('desktop-remote-sync-page.png'), animations: 'disabled' });
      await navigation.getByRole('button', { name: '新对话' }).click();
      await expect(page.getByRole('region', { name: '对话同步', exact: true })).toHaveCount(0);
      await expect(page.getByRole('textbox', { name: '聊天消息', exact: true })).toBeVisible();
      await openSettings(page, () => page.screenshot({
        path: info.outputPath('desktop-remote-account-menu.png'), animations: 'disabled', caret: 'initial',
      }));
      await expect(page.getByRole('tab')).toHaveText([
        '自动切号', '代理设置', '图像设置', '数据目录', 'Codex 配置', '上下文',
        '消息发送', 'P2P 直连', '界面', '主题', '皮肤', '系统提示词',
      ]);
      await expect(dialog(page).locator('.ant-modal-title')).toHaveCSS('font-size', localTitleSize);
      await expect(dialog(page).getByRole('tab', { name: '界面', exact: true }).locator('span').first())
        .toHaveCSS('font-size', localNavigationSize);
      await verifyBounds(page);
      await page.screenshot({ path: info.outputPath('desktop-remote-settings-accounts.png'), animations: 'disabled' });
      await dialog(page).getByRole('table').scrollIntoViewIfNeeded();
      await page.screenshot({ path: info.outputPath('desktop-remote-settings-account-table.png'),
        animations: 'disabled' });
      await dialog(page).getByRole('spinbutton', { name: '默认剩余额度阈值', exact: true }).fill('12');
      await dialog(page).getByRole('button', { name: /^保\s*存$/ }).click();
      await openSettings(page);
      await expect(dialog(page).getByRole('spinbutton', { name: '默认剩余额度阈值', exact: true })).toHaveValue('12.0');
      const { imageTab, input, provider, model } = await selectImageModels(page, hosts[0],
        info.outputPath('desktop-remote-image-input.png'));
      await dialog(page).getByRole('tab', { name: '上下文', exact: true }).click();
      const capacity = dialog(page).getByRole('combobox', { name: 'remote-model 上下文容量', exact: true });
      await capacity.fill('256'); await capacity.blur();
      await expect.poll(() => hosts[0].evaluate(() => window.chatTest.demoState().operations
        .some(op => op.operation === 'guiModelContextWrite' && op.capacity === 256_000))).toBe(true);
      await page.screenshot({ path: info.outputPath('desktop-remote-settings-context.png'), animations: 'disabled' });
      await dialog(page).getByRole('tab', { name: '消息发送', exact: true }).click();
      const queue = dialog(page).getByRole('switch', { name: '待发送', exact: true });
      const localAgents = dialog(page).getByRole('switch', { name: '在本地使用其他电脑的 Agent' });
      await expect(localAgents).toBeChecked();
      await expect(queue).toBeChecked(); await queue.click(); await expect(queue).not.toBeChecked();
      await expect(localAgents).toBeChecked();
      await page.screenshot({ path: info.outputPath('desktop-remote-settings-messages.png'),
        animations: 'disabled', caret: 'initial' });
      await dialog(page).getByRole('tab', { name: '界面', exact: true }).click();
      await dialog(page).getByRole('switch').click();
      const font = dialog(page).getByRole('spinbutton', { name: '字体大小', exact: true });
      await font.fill('18'); await font.blur();
      await expect(page.getByRole('textbox', { name: '聊天消息', exact: true })).toHaveCSS('font-size', '18px');
      await expect(dialog(page).locator('.ant-modal-title')).toHaveCSS('font-size', localTitleSize);
      await page.screenshot({ path: info.outputPath('desktop-remote-settings-appearance.png'),
        animations: 'disabled' });
      await dialog(page).getByRole('tab', { name: '系统提示词', exact: true }).click();
      await expect(dialog(page).getByText('远程工作规则', { exact: true })).toBeVisible();
      await dialog(page).getByRole('switch', { name: '启用或禁用系统提示词注入' }).click();
      await expect(dialog(page).getByRole('switch', { name: '启用或禁用系统提示词注入' })).toBeChecked();
      await page.screenshot({ path: info.outputPath('desktop-remote-settings-prompts.png'), animations: 'disabled' });
      await closeSettings(page);
      await openSettings(page);
      await imageTab.click();
      await expect(provider).toContainText('image-v3');
      await input.click();
      await expect(provider).toContainText('vision-pro');
      await dialog(page).getByRole('tab', { name: '上下文', exact: true }).click();
      await expect(capacity).toHaveValue('256');
      await dialog(page).getByRole('tab', { name: '系统提示词', exact: true }).click();
      await expect(dialog(page).getByRole('switch', { name: '启用或禁用系统提示词注入' })).toBeChecked();
      await closeSettings(page);
      await chooseHost(page, 'Home PC');
      await openSettings(page);
      await expect(dialog(page).getByRole('spinbutton', { name: '默认剩余额度阈值', exact: true })).toHaveValue('0.0');
      await imageTab.click();
      await expect(model('跟随聊天账户')).toBeChecked();
      await input.click();
      await expect(model('跟随聊天账户')).toBeChecked();
      expect(await hosts[1].evaluate(() => window.chatTest.demoState().operations
        .some(op => String(op.operation).endsWith('Write')))).toBe(false);
      const localWrites = await page.evaluate(() => {
        const settingsWrite =
          /^codex_gui_set_(auto_switch_settings|model_context|system_prompt_settings|image_(input_)?account)$/;
        return window.remoteGuiFixture.commands.filter(command => settingsWrite.test(command));
      });
      expect(localWrites).toEqual([]);
      expect(errors).toEqual([]);
    });
}

for (const view of configViews) {
  test(`Agent Hub Codex config stays on the built-in home at ${view.width} ${view.mode}`,
    async ({ context, page }, info) => {
      test.setTimeout(120_000);
      const host = await context.newPage();
      const socket = encodeURIComponent(endpoint);
      await host.goto(`/e2e/chat-harness.html?role=desktop&demo&device=computer-one&socket=${socket}`);
      await expect(host.locator('#status')).toHaveText('registered');
      await page.setViewportSize({ width: view.width, height: 900 });
      await page.goto(`/e2e/remote-gui-harness.html?settings&font=${view.font}&socket=${socket}`
        + (view.mode === 'dark' ? '&dark' : ''));
      await openSettings(page);
      await checkAgentHubConfig(page, info, 'desktop-local');
      await verifyBounds(page);
      await closeSettings(page);
      const configCalls = () => page.evaluate(() => window.remoteGuiFixture.commands
        .filter(command => command.endsWith('_codex_config_document')));
      const localCalls = await configCalls();
      expect(localCalls).toContain('patch_codex_config_document');
      expect(localCalls).toContain('save_codex_config_document');
      await chooseHost(page, 'Office PC');
      await expect(page.locator('.gui-remote-workspace:visible .chat-connection-status'))
        .toContainText(/P2P|Relay/, { timeout: 25_000 });
      await openSettings(page);
      await checkAgentHubConfig(page, info, 'desktop-remote');
      await verifyBounds(page);
      expect(await configCalls()).toEqual(localCalls);
    });
}

test('manage the Agent Hub data folder on the selected host', async ({ context, page }, info) => {
  test.setTimeout(100_000);
  const host = await context.newPage();
  await host.goto('/e2e/chat-harness.html?role=desktop&demo&device=computer-one&socket=' + encodeURIComponent(endpoint));
  await expect(host.locator('#status')).toHaveText('registered');
  await page.setViewportSize({ width: 1280, height: 850 });
  await page.goto('/e2e/remote-gui-harness.html?settings&socket=' + encodeURIComponent(endpoint));
  for (const mode of ['local', 'remote']) {
    if (mode === 'remote') {
      await chooseHost(page, 'Office PC');
      await expect(page.locator('.gui-remote-workspace:visible .chat-connection-status')).toContainText(/P2P|Relay/, { timeout: 25_000 });
    }
    await openSettings(page);
    await dialog(page).getByRole('tab', { name: '数据目录' }).click();
    await expect(dialog(page).getByText('D:/AgentHub/.codex', { exact: true })).toBeVisible();
    await page.screenshot({ path: info.outputPath(mode + '-folders.png'), animations: 'disabled' });
    await dialog(page).getByRole('button', { name: '选择新目录' }).click();
    const picker = page.getByRole('dialog', { name: '选择新目录', exact: true });
    await picker.getByRole('option', { name: /WorkData/ }).click();
    await page.screenshot({ path: info.outputPath(mode + '-picker.png'), animations: 'disabled' });
    await picker.getByRole('button', { name: '选择文件夹', exact: true }).click();
    await expect(dialog(page).getByRole('radio', { name: '复制当前目录的数据' })).toBeChecked();
    if (mode === 'remote') await dialog(page).getByRole('radio', { name: '从空目录开始' }).check();
    await page.screenshot({ path: info.outputPath(mode + '-confirm.png'), animations: 'disabled' });
    await dialog(page).getByRole('button', { name: '确认更换' }).click();
    await expect(dialog(page).getByText('下次启动时使用：D:/AgentHub/WorkData')).toBeVisible();
    await dialog(page).getByRole('button', { name: '撤销更换' }).click();
    await dialog(page).getByRole('button', { name: '切回此目录' }).click();
    await expect(dialog(page).getByRole('radio')).toHaveCount(0);
    await dialog(page).getByRole('button', { name: '确认更换' }).click();
    await expect(dialog(page).getByText(/下次启动时使用：C:/)).toBeVisible();
    await closeSettings(page);
  }
});

for (const remote of [false, true]) {
  caretTest(`remote desktop permissions use compact dialog sizing on ${remote ? 'remote' : 'local'} desktop`,
    async ({ page }, info) => {
      caretTest.setTimeout(120_000);
      await page.setViewportSize({ width: 1920, height: 1080 });
      if (remote) await connectRemoteWorkspace(page, await page.context().newPage(), true);
      else await openDashboard(page, endpoint);
      await page.locator('.app-sidebar').getByRole('button', { name: '设置', exact: true }).click();
      const open = page.getByRole('button', { name: '远程设置', exact: true });
      const modal = page.getByRole('dialog', { name: '远程设置' });
      const panel = modal.locator('.ant-modal-content');
      const body = modal.locator('.ant-modal-body');
      const label = modal.locator('label[for="remote-desktop-enabled"]');
      const capture = (state: string) => page.screenshot({
        path: info.outputPath(`${state}.png`), animations: 'disabled', caret: 'initial',
      });
      await open.click();
      await expect(modal.getByRole('status')).toBeVisible();
      await expect(modal.locator('.ant-modal-title')).toHaveCSS('font-size', '14px');
      await expect(label).toHaveCSS('font-size', '12px');
      await expect(modal.locator('#remote-desktop-enabled-description')).toHaveCSS('font-size', '10px');
      await expect(panel).toHaveCSS('width', '680px');
      expect(await body.evaluate(el => el.scrollHeight <= el.clientHeight)).toBe(true);
      await capture('wide');
      await page.keyboard.press('Escape');
      await expect(modal).toBeHidden();
      await page.locator('.settings-page').getByText('暗黑', { exact: true }).click();
      await page.locator('.font-size-control input').fill('24');
      await page.locator('.font-size-control input').press('Enter');
      await open.click();
      await expect(label).toHaveCSS('font-size', '20px');
      await expect(modal.locator('.ant-modal-title')).toHaveCSS('font-size', '24px');
      await expect(panel).toHaveCSS('height', '720px');
      await page.setViewportSize({ width: 920, height: 680 });
      await expect(modal).toBeInViewport({ ratio: 0.99 });
      const fits = await body.evaluate(el => el.scrollWidth <= el.clientWidth && el.scrollHeight > el.clientHeight);
      expect(fits).toBe(true);
      await capture('narrow-large-font');
      await body.hover();
      await page.mouse.wheel(0, await body.evaluate(el => el.scrollHeight));
      await expect(body.locator('p').last()).toBeInViewport({ ratio: 0.99 });
      await capture('narrow-large-font-bottom');
    });

  caretTest(`settings page search on ${remote ? 'remote' : 'local'} desktop`, async ({ page }, info) => {
    caretTest.setTimeout(120_000);
    await checkSettingsSearch(page, info, endpoint, remote);
  });
}

for (const dark of [false, true]) {
  for (const font of [14, 20]) {
    for (const local of [true, false]) for (const engine of ['Codex', 'Claude', 'Gemini'] as const) {
      const mode = local ? 'local agent' : 'remote';
      caretTest(`${engine} project computer on ${mode} ${dark ? 'dark' : 'light'} ${font}px`,
        async ({ page }) => {
          caretTest.setTimeout(120_000);
          await checkProjectComputer(page, endpoint, { local, dark, font, engine });
        });
    }
    caretTest(`local agent menu with ${dark ? 'dark' : 'light'} theme at ${font}px`, async ({ page }) => {
      caretTest.setTimeout(90_000);
      await checkLocalAgentMenu(page, endpoint, { dark, font });
    });
  }
  caretTest(`local agent remote commands and edited files on ${dark ? 'relay' : 'P2P'}`, async ({ page }) => {
    caretTest.setTimeout(150_000);
    await checkLocalAgent(page, endpoint, dark);
  });
}
