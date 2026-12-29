import { test, expect, type Page, type TestInfo } from '@playwright/test';
import { DEMO_ACCOUNTS, DEMO_INFO } from '../src/demo';
import type { ModelSettingsSnapshot } from '../src/pages/codexGui/threadModelSettings';
import { localBackend, nativeShell } from './cli-gui-support';
import { dragReasoning } from './antigravity-models';

function capture(page: Page, info: TestInfo, state: string) {
  return page.screenshot({ path: info.outputPath(`dashboard-${state}.png`), animations: 'disabled', caret: 'initial' });
}

async function dashboardBackend(page: Page) {
  await nativeShell(page);
  await localBackend(page);
  await page.addInitScript(() => {
    localStorage.setItem('codex-switch:language', 'zh');
    localStorage.setItem('codex-switch:navigation-style', 'sidebar');
    window.open = () => null;
  });
  await page.route(/^https:\/\//, route => route.abort());
  let selection = { kind: 'account', id: DEMO_ACCOUNTS[0].id };
  let settings: ModelSettingsSnapshot = { threadId: null, selection: null, revision: 0 };
  await page.route('**/__codex_switch__/api/invoke', async route => {
    const { command, args = {} } = route.request().postDataJSON();
    const respond = (result: unknown) => route.fulfill({ json: { ok: true, result } });
    if (command === 'get_app_info') return respond(DEMO_INFO);
    if (command === 'get_app_settings') return respond({ language: 'zh', privacyMode: true });
    if (command === 'get_cloud_auth_state') return respond({ enabled: false, authenticated: false });
    if (command === 'get_local_proxy_status') return respond({ running: false, port: 18080 });
    if (command === 'list_accounts') return respond([DEMO_ACCOUNTS[0]]);
    if (command === 'codex_gui_account_selection') return respond(selection);
    if (command === 'codex_gui_switch_account') { selection = args.selection; return respond(selection); }
    if (command === 'codex_gui_model_settings') return respond(settings);
    if (command === 'codex_gui_set_model_settings') {
      settings = { threadId: args.threadId ?? null, selection: args.selection, revision: settings.revision + 1 };
      return respond(settings);
    }
    if (command === 'codex_gui_auto_switch_settings') return respond({ enabled: false, mode: 'sequential',
      minimumRemainingPercent: 0, fallbackProviderId: null, accounts: [] });
    if (command === 'codex_gui_devices') return respond({ currentDeviceId: 'local', devices: [] });
    if (command.startsWith('list_') || command.startsWith('fetch_cloud_')) return respond([]);
    if (command.startsWith('codex_gui_') || command === 'cli_gui_request') return route.fallback();
    return respond(null);
  });
  return { account: () => selection, model: () => settings.selection };
}

type Dashboard = Awaited<ReturnType<typeof dashboardBackend>>;

async function saveAndSelect(page: Page, info: TestInfo, backend: Dashboard) {
  await page.goto('/index.html?antigravityDashboard&proxyOff', { waitUntil: 'domcontentloaded' });
  const sidebar = page.locator('.app-sidebar');
  const trigger = page.getByRole('button', { name: /^切换 GUI 账户：/ });
  await expect(trigger).toBeVisible({ timeout: 60_000 });
  const snapshot = () => page.evaluate(async () => {
    const path = '/e2e/antigravity-fixture.ts';
    const { managedProviders, calls } = await import(path);
    const activated = calls.some((item: { action: string }) => item.action === 'activate');
    return { providers: managedProviders(), activated };
  });
  expect((await snapshot()).providers).toEqual([]);
  await sidebar.getByRole('button', { name: '账户管理', exact: true }).click();
  await page.getByRole('button', { name: '添加/更新账户', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Antigravity', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '添加 / 更新 Antigravity 账户', exact: true });
  await dialog.getByRole('button', { name: /使用 Google 账户登录/ }).click();
  await dialog.getByLabel('授权返回链接', { exact: true })
    .fill('http://localhost:8085/callback?state=fixture-state&code=fixture-code');
  await dialog.getByRole('button', { name: '验证并保存' }).click();
  await expect(dialog).toBeHidden();
  await sidebar.getByRole('button', { name: 'Agent Hub', exact: true }).click();
  await trigger.click();
  const option = page.getByRole('region', { name: '账户列表' }).getByRole('button', { name: /Antigravity/ });
  await expect(option).toBeEnabled({ timeout: 15_000 });
  const search = page.getByLabel('搜索账号或 Provider');
  await search.fill('ANTIGRAVITY@example.test');
  await expect(option).toBeEnabled();
  await expect(option).toContainText('antig*****.test');
  expect(await option.evaluate(node => node.outerHTML)).not.toContain('antigravity@example.test');
  await search.clear();
  await option.click();
  await expect(trigger).toContainText('Antigravity');
  await trigger.click();
  await expect(option).toHaveAttribute('aria-pressed', 'true');
  const current = await snapshot();
  expect(backend.account()).toEqual({ kind: 'provider', id: current.providers[0].id });
  expect(current.activated).toBe(false);
  await capture(page, info, 'agent-hub');
  await page.keyboard.press('Escape');
}

async function checkReasoning(page: Page, info: TestInfo, backend: Dashboard) {
  const models = page.getByRole('button', { name: /^模型与推理强度/ });
  await models.click({ timeout: 15_000 });
  await page.getByRole('button', { name: '选择模型', exact: true }).click();
  const gemini = page.getByRole('menuitemradio', { name: 'gemini-3.1-pro', exact: true });
  await expect(gemini).toBeEnabled({ timeout: 15_000 });
  await expect(page.getByRole('menuitemradio', { name: /gemini-3\.1-pro-/i })).toHaveCount(0);
  await expect(page.getByRole('menuitemradio', { name: /claude-sonnet-4-5/i })).toBeEnabled();
  await gemini.hover();
  await expect(page.locator('.ant-tooltip:visible')).toHaveCount(0);
  await capture(page, info, 'models');
  await gemini.click();
  await expect(models).toContainText('gemini-3.1-pro');
  const slider = page.getByRole('slider', { name: '推理强度', exact: true });
  await expect(slider).toHaveAttribute('max', '2');
  await expect(slider).toHaveValue('2');
  await dragReasoning(page, 1, 0.5);
  await expect.poll(backend.model).toMatchObject({ model: 'gemini-3.1-pro', effort: 'medium' });
  await expect(slider).toHaveValue('1');
  await expect(models).toContainText('中');
  await capture(page, info, 'slider');
  await dragReasoning(page, 0.5, 0);
  await expect.poll(() => backend.model()?.effort).toBe('low');
  await slider.press('ArrowRight');
  await expect.poll(() => backend.model()?.effort).toBe('medium');
  for (const [model, effort] of [['claude-opus-5-5', 'max'], ['gemini-helium', 'xhigh']]) {
    await page.getByRole('button', { name: '选择模型', exact: true }).click();
    await page.getByRole('menuitemradio', { name: model, exact: true }).click();
    await expect(slider).toHaveAttribute('max', '3');
    await dragReasoning(page, 2 / 3, 1);
    await expect.poll(backend.model).toMatchObject({ model, effort });
    await capture(page, info, model.split('-')[0] + '-' + effort);
  }
  await expect(models).not.toHaveAttribute('data-model-unavailable', 'true');
  await page.getByText('想一起完成什么？', { exact: true }).click();
  await expect(models).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByText(/Antigravity 账户已保存/)).toBeHidden();
  await capture(page, info, 'selected');
}

test('save login, select it immediately in Agent Hub and leave external routing off', async ({ page }, info) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const backend = await dashboardBackend(page);
  await saveAndSelect(page, info, backend);
  await checkReasoning(page, info, backend);
  expect(errors).toEqual([]);
});
