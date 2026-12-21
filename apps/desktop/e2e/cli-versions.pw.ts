import { expect, test, type Page, type Locator } from '@playwright/test';
import { resolve } from 'node:path';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';
import { localBackend, nativeShell } from './cli-gui-support';
import { runningFixtureThreads } from './running-conversations-fixture';
import type { CliUpdatePolicy } from '../../../shared/cli/installerState';

const evidence = resolve('../../.artifacts/agenthub-cli-versions/screens');
const available = ['0.179.0', '0.178.0', '0.177.4', '0.177.3', '0.177.1', '0.177.0', '0.176.1', '0.176.0',
  '0.175.0', '0.174.0', '0.173.0', '0.172.0'];
const transparent = 'rgba(0, 0, 0, 0)';
test.use({ launchOptions: testBrowserLaunchOptions({
  args: ['--blink-settings=caretBrowsingEnabled=true'], ignoreDefaultArgs: ['--hide-scrollbars'],
}) });

type Scenario = { offline?: boolean; legacy?: boolean; running?: boolean; hold?: Promise<void> };

async function versionHost(page: Page, mode: string, scenario: Scenario = {}) {
  if (mode !== 'web') await nativeShell(page);
  await localBackend(page, true, { threads: scenario.running ? runningFixtureThreads() : undefined });
  let version = '0.179.0';
  let policy: CliUpdatePolicy = { mode: 'automatic' };
  const changes: CliUpdatePolicy[] = [];
  const calls: string[] = [];
  await page.route('**/__codex_switch__/api/invoke', async route => {
    const { command, args } = route.request().postDataJSON();
    if (!command.startsWith('codex_gui_cli_')) return route.fallback();
    calls.push(command);
    const reply = (result: unknown) => route.fulfill({ json: { ok: true, result } });
    const fail = (error: string) => route.fulfill({ json: { ok: false, error } });
    if (command === 'codex_gui_cli_versions') {
      if (args.page === 0) return reply({ versions: [version, '0.178.0'], hasMore: false });
      if (scenario.offline) return fail('offline');
      return reply({ versions: args.page === 1 ? available : ['0.171.0'], hasMore: args.page === 1 });
    }
    if (command === 'codex_gui_cli_check') return reply({ version, size: 0, ready: false });
    if (command === 'codex_gui_cli_set_policy') {
      changes.push(args.policy);
      if (args.policy.mode === 'pinned') await scenario.hold;
      if (args.policy.version === '0.1.0') return fail('client.cliVersions.unavailable');
      policy = args.policy;
      if (policy.mode === 'pinned') version = policy.version;
    }
    return reply({ version, policy: scenario.legacy ? undefined : policy, release: null });
  });
  return { calls, changes };
}

function controls(page: Page, mode: string) {
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  return { button, trigger: button(mode === 'local' ? 'Codex CLI 更新' : '远程 Codex CLI 更新'),
    search: page.getByRole('textbox', { name: '搜索或输入完整版本号' }),
    panel: page.locator('.ant-popover-inner:visible') };
}

async function capture(page: Page, panel: Locator, label: string) {
  await expect(panel).toBeInViewport({ ratio: 1 });
  await expect(panel.locator('..')).toHaveCSS('opacity', '1');
  expect((await panel.boundingBox())!.width).toBeLessThanOrEqual(400);
  expect(await panel.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
  await page.screenshot({ path: resolve(evidence, label + '.png'), animations: 'disabled', caret: 'initial',
    style: 'input { caret-animation: manual; }' });
}

async function verifyPicker(page: Page, menu: ReturnType<typeof controls>, shot: (phase: string) => Promise<void>) {
  const { button, search, panel } = menu;
  await expect(search).toBeEditable();
  await expect(search).not.toHaveCSS('caret-color', transparent);
  await expect(button('固定版本')).toBeDisabled();
  const list = panel.getByRole('region', { name: '选择历史版本' });
  await expect(list.getByRole('radio')).toHaveCount(available.length);
  const metrics = await list.evaluate(node => ({
    overflow: node.scrollHeight > node.clientHeight,
    width: getComputedStyle(node, '::-webkit-scrollbar').width,
    color: getComputedStyle(node).scrollbarColor,
    buttons: getComputedStyle(node, '::-webkit-scrollbar-button').display,
    thumb: getComputedStyle(node, '::-webkit-scrollbar-thumb').minHeight,
    right: node.parentElement!.getBoundingClientRect().right - node.getBoundingClientRect().right,
  }));
  expect(metrics).toEqual({ overflow: true, width: '8px', color: 'auto', buttons: 'none', thumb: '36px', right: 0 });
  await list.hover();
  await shot('history');
  await page.mouse.wheel(0, 1500);
  await expect(button('加载更多')).toBeInViewport({ ratio: 1 });
  await button('加载更多').click();
  await expect(list.getByRole('radio')).toHaveCount(available.length + 1);
  await list.hover();
  await page.mouse.wheel(0, 1000);
  await expect(list.getByText('0.171.0')).toBeInViewport({ ratio: 1 });
  await shot('last');
  await search.fill('0.178.0');
  await expect(list.getByRole('radio')).toHaveCount(1);
  expect(await list.evaluate(node => node.scrollHeight <= node.clientHeight)).toBe(true);
  await expect(list.getByRole('radio')).toBeChecked();
  await shot('search');
}

for (const mode of ['local', 'remote', 'web']) {
  for (const dark of [false, true]) for (const large of [false, true]) {
    const name = mode + (dark ? '-dark' : '-light') + (large ? '-large' : '-default');
    test('codex version selection ' + name, async ({ page }) => {
      await page.setViewportSize(large ? { width: 940, height: 780 } : { width: 1366, height: 864 });
      const host = await versionHost(page, mode);
      const menu = controls(page, mode);
      const { button, trigger, panel } = menu;
      const shot = (phase: string) => capture(page, panel, name + '-' + phase);
      await page.goto('/e2e/cli-gui-harness.html?hub&cliVersions&mode=' + mode
        + (mode === 'web' ? '' : '&native')
        + (large ? '&large' : '') + (dark ? '&dark' : ''), { waitUntil: 'domcontentloaded' });
      await trigger.click();
      await expect(button('暂停更新')).toBeEnabled();
      await expect(button('暂停更新')).toHaveCSS('caret-color', transparent);
      const font = mode === 'web' ? [14, 20] : [12, 16];
      await expect(button('暂停更新')).toHaveCSS('font-size', font[Number(large)] + 'px');
      if (mode === 'local') await expect(button('手动下载')).toBeVisible();
      await shot('automatic');
      await button('暂停更新').click();
      await expect(page.getByText('已暂停自动更新', { exact: true })).toBeVisible();
      await shot('paused');
      await button('选择历史版本').click();
      await verifyPicker(page, menu, shot);
      expect(host.changes).toEqual([{ mode: 'paused' }]);
      await button('固定为 0.178.0').click();
      await expect(page.getByText('已固定为 0.178.0')).toBeVisible();
      await expect(button('恢复自动更新')).toBeEnabled();
      await expect(panel.locator('[data-install-phase]')).toHaveCount(0);
      await expect(button('检查版本')).toHaveCount(0);
      await expect(button('手动下载')).toHaveCount(0);
      await expect(page.locator('.cli-gui-engine:visible')).toContainText('0.178.0');
      await shot('pinned');
      const before = host.calls.filter(command => command === 'codex_gui_cli_check').length;
      await page.reload({ waitUntil: 'domcontentloaded' });
      await trigger.click();
      await expect(page.getByText('已固定为 0.178.0')).toBeVisible();
      expect(host.calls.filter(command => command === 'codex_gui_cli_check')).toHaveLength(before);
      await button('恢复自动更新').click();
      await expect(button('暂停更新')).toBeVisible();
      expect(host.changes).toEqual([{ mode: 'paused' }, { mode: 'pinned', version: '0.178.0' }, { mode: 'automatic' }]);
      expect(host.calls).not.toContain('codex_gui_cli_install');
    });
  }
}

test('offline versions remain selectable and failed exact requests preserve the original version', async ({ page }) => {
  const host = await versionHost(page, 'local', { offline: true });
  const { button, trigger, search, panel } = controls(page, 'local');
  await page.goto('/e2e/cli-gui-harness.html?mode=local&native&cliVersions', { waitUntil: 'domcontentloaded' });
  await trigger.click();
  await button('选择历史版本').click();
  await expect(button('重试')).toBeVisible();
  await search.fill('0.1.0');
  await button('固定为 0.1.0').click();
  await expect(panel.getByRole('alert')).toContainText('此版本没有适用于这台电脑的安装包');
  await capture(page, panel, 'local-light-offline-failure');
  await button('返回').click();
  await expect(panel.getByRole('heading')).toHaveText('Codex 0.179.0');
  await button('选择历史版本').click();
  await panel.getByText('0.178.0').click();
  await button('固定为 0.178.0').click();
  await expect(panel.getByText('已固定为 0.178.0')).toBeVisible();
  expect(host.changes).toHaveLength(2);
});

test('the old remote host keeps its manual controls without receiving a policy request', async ({ page }) => {
  const host = await versionHost(page, 'remote', { legacy: true });
  const { button, trigger, panel } = controls(page, 'remote');
  await page.goto('/e2e/cli-gui-harness.html?hub&mode=remote&native&cliVersions');
  await trigger.click();
  await expect(panel).toContainText('请先更新远程电脑上的 Remote AI');
  await expect(button('暂停更新')).toHaveCount(0);
  await expect(button('选择历史版本')).toHaveCount(0);
  await capture(page, panel, 'remote-light-legacy');
  await button('检查版本').click();
  await expect(button('已是最新版本')).toBeVisible();
  expect(host.changes).toHaveLength(0);
});

test('a running task allows a pause and blocks changing the executable', async ({ page }) => {
  const host = await versionHost(page, 'local', { running: true });
  const { trigger, button, panel } = controls(page, 'local');
  await page.goto('/e2e/cli-gui-harness.html?hub&mode=local&native&cliVersions&running');
  await page.getByText('检查浏览器入口', { exact: true }).first().click();
  await trigger.click();
  await button('暂停更新').click();
  await button('选择历史版本').click();
  await panel.getByText('0.178.0').click();
  await expect(button('固定为 0.178.0')).toBeDisabled();
  await expect(panel).toContainText('任务仍在运行');
  await capture(page, panel, 'local-light-busy');
  expect(host.changes).toEqual([{ mode: 'paused' }]);
});

test('an exact download keeps the previous version while the menu is closed', async ({ page }) => {
  let finish!: () => void;
  const hold = new Promise<void>(resolve => { finish = resolve; });
  const host = await versionHost(page, 'local', { hold });
  const { trigger, button, panel, search } = controls(page, 'local');
  await page.goto('/e2e/cli-gui-harness.html?hub&mode=local&native&cliVersions&dark');
  await trigger.click();
  await button('选择历史版本').click();
  await search.fill('0.15.0-alpha..1');
  await expect(button('固定版本')).toBeDisabled();
  await search.fill('v0.175.0');
  await button('固定为 0.175.0').click();
  await expect.poll(() => host.changes.length).toBe(1);
  await page.evaluate(() => {
    const shell = window as Window & { emitNativeTestEvent: (name: string, event: unknown) => void };
    const progress = { downloaded: 69_317_122, total: 198_048_919, phase: 'downloading' };
    shell.emitNativeTestEvent('codex-gui-download', progress);
  });
  await expect(panel.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '35');
  await capture(page, panel, 'local-dark-downloading');
  await trigger.click();
  await expect(panel).toBeHidden();
  await trigger.click();
  await expect(panel.getByRole('heading')).toHaveText('Codex 0.179.0');
  await expect(panel).toContainText('正在切换到 0.175.0');
  await expect(button('选择历史版本')).toBeDisabled();
  await capture(page, panel, 'local-dark-switching');
  finish();
  await expect(panel).toContainText('已固定为 0.175.0');
  expect(host.changes).toEqual([{ mode: 'pinned', version: '0.175.0' }]);
});

for (const [language, history] of [
  ['en', 'Choose a previous version'], ['ja', '過去のバージョンを選択'], ['ru', 'Выбрать предыдущую версию'],
]) {
  test('the version picker fits a short window at maximum font size in ' + language, async ({ page }) => {
    await page.setViewportSize({ width: 940, height: 620 });
    await versionHost(page, 'web');
    const { trigger, button, panel } = controls(page, 'web');
    await page.goto('/e2e/cli-gui-harness.html?mode=web&maximum&cliVersions');
    await trigger.click();
    await page.evaluate(lang => {
      const app = window as Window & { setCliLanguage: (language: string) => void };
      app.setCliLanguage(lang);
    }, language);
    await button(history).click();
    await panel.getByRole('textbox').fill('0.175.0');
    await expect(panel.getByRole('radio')).toBeChecked();
    const pin = panel.getByRole('button').filter({ hasText: '0.175.0' });
    await pin.scrollIntoViewIfNeeded();
    await expect(pin).toBeInViewport({ ratio: 1 });
    await capture(page, panel, 'web-light-maximum-' + language);
  });
}
