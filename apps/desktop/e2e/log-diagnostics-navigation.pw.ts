import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';
import { preferences } from './mind-map-support';
import { openDiagnostics, type Host } from './proxy-session-support';

test.use({ launchOptions: testBrowserLaunchOptions({ args: ['--blink-settings=caretBrowsingEnabled=true'] }) });

const now = Math.floor(Date.now() / 1000);
const historySize = 132;

function sessions(count: number) {
  return Array.from({ length: 24 }, (_, index) => ({
    id: 'session-' + index, title: index === 11 ? '检查流式响应' : '对话记录 ' + (index + 1),
    connectedAt: now - 3000, lastSeenAt: now - index, client: 'codex_switch_gui',
    activeRequests: index === 11 ? 1 : 0, requestCount: index === 11 ? count : 8,
    inputTokens: 8300, outputTokens: 2600, totalTokens: 10900, cachedTokens: 300, reasoningTokens: 270,
  }));
}

function request(id: number) {
  return {
    id, startedAt: now - 10 - (historySize - id) * 3, model: 'gpt-5.6-sol', serviceTier: 'default',
    statusCode: 200, reasoningEffort: 'high', responseTimeMs: 820, firstResponseTimeMs: 185, totalTokens: 1024,
    http: { method: 'POST', path: '/v1/responses', headerRevision: 1, requestHeaders: [], responseHeaders: [] },
  };
}

function logPage(args: { source?: string; pagination: { page: number } }) {
  const { page } = args.pagination;
  const entries = Array.from({ length: 10 }, (_, index) => {
    const id = 30 - ((page - 1) * 10 + index);
    return { id, source: args.source || 'proxy', createdAt: new Date((now - id) * 1000).toISOString(),
      message: '诊断记录 ' + id, statusCode: 502 };
  });
  return { entries, total: 30, page, hasMore: page < 3, snapshotId: 30 };
}

function backend(host: Host) {
  const reads = { sessions: 0, requests: 0, headers: 0, bodies: 0, logs: 0 };
  let count = historySize;
  function invoke(command: string, args: unknown) {
    if (command === 'plugin:window|is_visible') return true;
    if (command === 'plugin:window|is_minimized') return false;
    if (command === 'get_official_usage_summary') return { accounts: [], status: 'signedOut', updatedAt: now };
    if (command === 'list_error_logs') {
      reads.logs++;
      return logPage(args as Parameters<typeof logPage>[0]);
    }
    if (command === 'list_proxy_sessions') {
      reads.sessions++;
      return sessions(count);
    }
    if (command === 'list_proxy_session_requests') {
      const { view } = args as { view: 'summary' | { request: number } };
      if (view === 'summary') {
        reads.requests++;
        return Array.from({ length: count }, (_, index) => request(count - index));
      }
      reads.bodies++;
      return [{ ...request(view.request), response: '收到第一个分片。\n收到第二个分片。\n传输完成。' }];
    }
    if (command === 'get_proxy_session_headers') {
      reads.headers++;
      return { requestHeaders: [['X-Request-Id', 'example-67']], responseHeaders: [], upstream: [] };
    }
    if (host === 'hosted-web') {
      if (command === 'get_app_info') return { version: 'test', codexHome: 'C:/fixture' };
      if (command === 'get_app_settings') return { language: 'zh', privacyMode: true };
      if (command === 'get_cloud_auth_state') return { authenticated: false };
      if (command === 'codex_gui_devices') return { currentDeviceId: 'office', devices: [] };
      if (command === 'codex_gui_events') return { events: [] };
      if (command.startsWith('list_') || command.startsWith('fetch_cloud_')) return [];
    }
  }
  return { reads, invoke, insert: () => { count++; } };
}

async function setup(page: Page, info: TestInfo, host: Host, label: string) {
  const api = backend(host);
  await page.addInitScript(() => {
    localStorage.setItem('codex-switch:discovery-sidebar-tools', JSON.stringify(['logDiagnostics', 'tokens']));
    localStorage.setItem('codex-switch:sidebar-collapsed', 'true');
  });
  await openDiagnostics(page, host, api.invoke, 'sidebar');
  const sidebar = page.locator('.sidebar-tabs');
  const panel = page.getByRole('complementary', { name: /请求详情.*检查流式响应/ });
  const switcher = page.getByRole('radiogroup', { name: '日志诊断' });
  const proxy = switcher.getByText('代理日志', { exact: true });
  const capture = (state: string) => page.screenshot({
    path: info.outputPath(label + '-' + state + '.png'), animations: 'disabled', caret: 'initial',
  });
  const leave = async () => {
    await sidebar.getByRole('button', { name: 'Token 汇总' }).click();
    await expect(page.getByRole('heading', { name: 'Token 消耗汇总' })).toBeVisible();
    await expect(proxy).toBeHidden();
  };
  const back = () => sidebar.getByRole('button', { name: '日志诊断' }).click();
  return { api, panel, switcher, proxy, capture, leave, back, page };
}
type View = Awaited<ReturnType<typeof setup>>;

async function checkSwitcher({ page, switcher, proxy, capture }: View) {
  const main = page.getByRole('main');
  await expect(switcher.getByRole('radio', { name: '错误日志' })).toBeChecked();
  await expect(main.getByText(/^(运行记录|日志诊断|代理会话)$/)).toHaveCount(0);
  await expect(main.getByText('诊断记录 30', { exact: true })).toBeVisible();
  const errors = switcher.getByText('错误日志', { exact: true });
  const body = main.getByRole('region', { name: '错误日志' }).getByText('全部', { exact: true });
  const fontSize = (element: Element) => parseFloat(getComputedStyle(element).fontSize);
  expect(await errors.evaluate(fontSize)).toBeGreaterThan(await body.evaluate(fontSize));
  expect(await proxy.evaluate(fontSize)).toBe(await errors.evaluate(fontSize));
  const left = (await errors.boundingBox())!;
  const right = (await proxy.boundingBox())!;
  expect(left.y).toBe(right.y);
  expect(left.x + left.width).toBeLessThanOrEqual(right.x);
  await capture('errors');
}

async function checkTable({ api, panel, switcher, proxy, capture, leave, back, page }: View) {
  await proxy.click();
  const region = page.getByRole('region', { name: '代理会话管理' });
  await expect(region.locator('button[data-session-id="session-0"]')).toBeVisible();
  await expect(page.getByRole('button', { name: '导出日志' })).toHaveCount(0);
  await expect(switcher.locator('.ant-segmented-item-selected')).toHaveText('代理日志');
  await capture('proxy');
  await region.locator('.ant-pagination-item-2').click();
  await region.locator('button[data-session-id="session-11"]').click();
  const table = panel.getByRole('table');
  await expect(table).toHaveAttribute('aria-rowcount', String(historySize + 1));
  const viewport = table.locator('..');
  const row = panel.getByRole('button', { name: '#67', exact: true });
  const height = await table.locator('tbody tr').first().evaluate(el => el.getBoundingClientRect().height);
  await viewport.hover();
  await page.mouse.wheel(0, Math.round(height * 60));
  await expect(row).toBeInViewport();
  const y = (await row.boundingBox())!.y;
  const element = await table.elementHandle();
  await capture('before');
  await leave();
  await capture('token-summary');
  await page.keyboard.press('Escape');
  api.insert();
  await back();
  await expect(page.getByRole('radio', { name: '代理日志' })).toBeChecked();
  await expect(table).toHaveAttribute('aria-rowcount', String(historySize + 2));
  expect(await element!.evaluate(node => node.isConnected)).toBe(true);
  await expect(row).toBeInViewport();
  expect(Math.abs((await row.boundingBox())!.y - y)).toBeLessThan(1);
  await expect(region.locator('.ant-pagination-simple-pager input')).toHaveValue('2');
  expect(api.reads.headers).toBe(0);
  await capture('restored');
}

async function checkInspector({ api, panel, capture, leave, back, page }: View) {
  const row = panel.getByRole('button', { name: '#67', exact: true });
  await row.click();
  await expect(panel.getByText('example-67')).toBeVisible();
  const general = panel.locator('details').first();
  await general.locator('summary').click();
  await leave();
  await back();
  await expect(row).toHaveAttribute('aria-current', 'true');
  await expect(general).toHaveJSProperty('open', false);
  await expect(panel.getByText('example-67')).toBeVisible();
  expect(api.reads.headers).toBe(1);
  await capture('headers');
  const response = panel.getByRole('tab', { name: '响应', exact: true });
  await response.click();
  const search = panel.getByRole('textbox', { name: '搜索内容' });
  await search.fill('分片');
  await search.press('Enter');
  await expect(panel.getByRole('status')).toHaveText('2 / 2');
  await leave();
  const before = { ...api.reads };
  await page.keyboard.press('Escape');
  const findAvailable = await page.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown', {
    key: 'f', ctrlKey: true, cancelable: true,
  })));
  expect(findAvailable).toBe(true);
  // Stay on the other page for a full refresh interval.
  await page.waitForTimeout(2200);
  expect(api.reads).toEqual(before);
  await back();
  await expect(response).toHaveAttribute('aria-selected', 'true');
  await expect(search).toHaveValue('分片');
  await expect(panel.getByRole('status')).toHaveText('2 / 2');
  await expect.poll(() => api.reads.requests).toBeGreaterThan(before.requests);
  expect(api.reads.bodies).toBe(before.bodies);
  await page.keyboard.press('Control+f');
  await expect(search).toBeFocused();
  await capture('response');
  await panel.getByRole('button', { name: '关闭请求详情' }).click();
  await leave();
  await back();
  await expect(page.locator('button[data-session-id="session-11"]')).toBeVisible();
  await expect(panel).toHaveCount(0);
}

async function checkErrorLogs({ page, api, capture, leave, back }: View) {
  const errors = page.getByText('错误日志', { exact: true });
  await errors.click();
  const region = page.getByRole('region', { name: '错误日志' });
  await region.locator('.ant-segmented').getByText('Codex CLI').click();
  await expect(region.locator('.ant-table-body .ant-tag').first()).toHaveText('Codex CLI');
  await region.locator('.ant-pagination-item-2').click();
  await expect(region.getByText('诊断记录 20', { exact: true })).toBeVisible();
  await leave();
  const reads = api.reads.logs;
  await back();
  await expect.poll(() => api.reads.logs).toBeGreaterThan(reads);
  await expect(page.getByRole('radio', { name: '错误日志' })).toBeChecked();
  await expect(region.locator('.ant-segmented-item-selected')).toHaveText('Codex CLI');
  await expect(region.locator('.ant-pagination-item-active')).toHaveText('2');
  await expect(region.getByText('诊断记录 20', { exact: true })).toBeVisible();
  await capture('error-logs');
}

for (const host of ['local', 'remote', 'hosted-web'] as const) for (const dark of [false, true]) {
  const label = host + (dark ? '-dark-18' : '-light-14');
  test(label + ' restores diagnostics after visiting Token Summary', async ({ page }, info) => {
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.setViewportSize(dark ? { width: 940, height: 820 } : { width: 1440, height: 900 });
    await preferences(page, dark ? 18 : 14, dark);
    const view = await setup(page, info, host, label);
    await checkSwitcher(view);
    await checkTable(view);
    await checkInspector(view);
    await checkErrorLogs(view);
    expect(errors).toEqual([]);
  });
}
