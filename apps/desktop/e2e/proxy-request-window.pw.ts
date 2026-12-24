import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';
import { preferences } from './mind-map-support';
import { openDiagnostics, type Host } from './proxy-session-support';

test.use({ launchOptions: testBrowserLaunchOptions({ args: ['--blink-settings=caretBrowsingEnabled=true'] }) });

const limit = 500;
const now = Math.floor(Date.now() / 1000);
const session = {
  id: 'history', title: '检查流式响应', client: 'codex_switch_gui', activeRequests: 1,
  connectedAt: now - 2000, lastSeenAt: now, totalTokens: 28_420, inputTokens: 26_306, outputTokens: 2114,
  reasoningTokens: 347, cachedTokens: 6500,
};

function request(id: number) {
  const pending = id === limit;
  const protocol = id % 2 ? 'WebSocket' : 'HTTP';
  const legacy = id === 1;
  const firstTokenTimeMs = protocol === 'WebSocket' ? 3061 : 410;
  return {
    // Keep the active row at three-digit elapsed seconds to exercise column sizing on every run.
    id, startedAt: now - 120 - (limit - id) * 3, statusCode: pending ? null : id % 17 ? 200 : 502,
    responseTimeMs: pending ? null : 3249, firstResponseTimeMs: pending ? null : 292,
    firstTokenTimeMs: pending || legacy ? null : firstTokenTimeMs,
    serviceTier: id % 7 ? 'default' : 'priority', reasoningEffort: id % 3 ? 'high' : 'medium',
    totalTokens: 3012, model: id === 250 ? 'long-model-name-for-windowing-regression' : 'gpt-5.6-sol',
    http: { method: 'POST', protocol: legacy ? undefined : protocol, path: '/v1/responses',
      headerRevision: 1, requestHeaders: [], responseHeaders: [] },
  };
}

async function history(page: Page, host: Host) {
  const reads: number[] = [];
  let polls = 0;
  let count = limit;
  await openDiagnostics(page, host, (command, args) => {
    if (command === 'list_error_logs') return { entries: [], total: 0, page: 1, hasMore: false, snapshotId: null };
    if (command === 'list_proxy_sessions') return [{ ...session, requestCount: count }];
    if (command === 'list_proxy_session_requests') {
      polls++;
      return Array.from({ length: Math.min(limit, count) }, (_, index) => request(count - index));
    }
    if (command === 'get_proxy_session_headers') {
      const { requestId } = args as { requestId: number };
      reads.push(requestId);
      return { requestHeaders: [['X-Request-Id', 'demo-' + requestId]], responseHeaders: [], upstream: [] };
    }
  });
  await page.getByText('代理日志', { exact: true }).click();
  await page.getByRole('button', { name: '查看详情' }).click();
  const panel = page.getByRole('complementary', { name: /请求详情/ });
  const table = panel.getByRole('table');
  const viewport = table.locator('..');
  const button = (id: number) => table.getByRole('button', { name: '#' + id, exact: true });
  await expect(table).toHaveAttribute('aria-rowcount', String(limit + 1));
  return { panel, table, viewport, button, reads, polls: () => polls, setCount: (n: number) => { count = n; } };
}
type History = Awaited<ReturnType<typeof history>>;

async function layout(table: Locator) {
  return table.evaluate(element => {
    const list = element.parentElement!;
    const bounds = list.getBoundingClientRect();
    const head = element.querySelector('th')!.getBoundingClientRect();
    const rows = [...element.querySelectorAll('tbody tr')];
    const visible = rows.filter(row => {
      const box = row.getBoundingClientRect();
      return box.bottom > head.bottom && box.top < bounds.top + list.clientHeight;
    });
    return {
      mounted: rows.length, visible: visible.length, height: rows[0].getBoundingClientRect().height,
      widths: [...element.querySelectorAll('th')].map(cell => cell.getBoundingClientRect().width),
      top: Math.abs(head.top - bounds.top), horizontal: list.scrollLeft, overflow: list.scrollWidth - list.clientWidth,
      firstColumn: Math.abs(rows[0].cells[0].getBoundingClientRect().left - bounds.left),
      scrollHeight: list.scrollHeight, clientHeight: list.clientHeight,
    };
  });
}

async function capture(info: TestInfo, state: string, view: History) {
  const metrics = await layout(view.table);
  expect(metrics.mounted).toBeLessThanOrEqual(metrics.visible + 14);
  expect(metrics.visible).toBeGreaterThan(0);
  expect(metrics.top).toBeLessThan(1);
  expect(metrics.firstColumn).toBeLessThan(1);
  const label = info.title.split(' ')[0];
  const path = info.outputPath(label + '-' + state + '.png');
  await view.panel.page().screenshot({ path, animations: 'disabled', caret: 'initial' });
  console.info(label, state, metrics.mounted, 'mounted,', metrics.visible, 'visible');
  return metrics;
}

async function checkList(view: History, info: TestInfo) {
  const { viewport, button, table, reads } = view;
  const page = table.page();
  await expect(button(500)).toBeInViewport();
  await expect(button(1)).toHaveCount(0);
  await expect(button(500)).toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
  const top = await capture(info, 'top', view);
  if (page.viewportSize()!.width >= 1440) expect(top.overflow).toBe(0);
  expect(Math.abs(top.scrollHeight - top.height * (limit + 1))).toBeLessThan(2);
  await viewport.hover();
  await page.mouse.wheel(0, Math.round(top.height * 246));
  await expect(button(250)).toBeInViewport();
  await expect(button(500)).toHaveCount(0);
  const middle = await capture(info, 'middle', view);
  expect(middle.widths).toEqual(top.widths);
  await page.mouse.wheel(2000, 50000);
  await expect(button(1)).toBeInViewport();
  await expect(button(1).locator('../..')).toHaveAttribute('aria-rowindex', '501');
  const bottom = await capture(info, 'bottom', view);
  expect(bottom.widths).toEqual(top.widths);
  expect(Math.abs(bottom.horizontal - bottom.overflow)).toBeLessThan(2);
  expect(bottom.scrollHeight).toBe(top.scrollHeight);
  // A partially covered number can look like a different measurement, e.g. 292 ms becomes 92 ms.
  const visibleTimes = await button(3).evaluate(element => {
    const cells = [...element.closest('tr')!.cells];
    const stickyEdge = cells[0].getBoundingClientRect().right;
    return cells.slice(-4, -1).filter(cell => {
      const range = document.createRange();
      range.selectNodeContents(cell);
      return range.getBoundingClientRect().left >= stickyEdge;
    }).map(cell => cell.textContent);
  });
  expect(visibleTimes).toEqual(['292 ms', '3.06 s', '3.2 s']);
  expect(reads).toEqual([]);
}

async function checkInspector(view: History, info: TestInfo) {
  const { panel, viewport, button, reads, polls } = view;
  const page = panel.page();
  await button(1).click();
  await expect(panel.getByText('demo-1', { exact: true })).toBeVisible();
  await expect(button(1)).toBeFocused();
  await capture(info, 'inspector', view);
  const before = polls();
  await viewport.hover();
  await page.mouse.wheel(0, -50000);
  await expect(button(500)).toBeInViewport();
  await expect(button(1)).toHaveCount(0);
  await expect.poll(polls).toBeGreaterThan(before);
  await expect(button(500)).toBeInViewport();
  expect(reads).toEqual([1]);
  await page.keyboard.press('Escape');
  await expect(button(1)).toBeFocused();
  await expect(button(1)).toBeInViewport();
  await page.keyboard.press('ArrowUp');
  await expect(button(2)).toBeFocused();
  await page.keyboard.press('Home');
  await expect(button(500)).toBeFocused();
  await expect(button(500)).toBeInViewport();
  await page.keyboard.press('ArrowDown');
  await expect(button(499)).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(button(498)).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(button(499)).toBeFocused();
  await page.keyboard.press('End');
  await expect(button(1)).toBeFocused();
  await expect(button(1)).toBeInViewport();
  await panel.getByRole('button', { name: '返回请求列表' }).click();
  await expect(button(1)).toBeFocused();
}

async function checkRefresh(view: History, info: TestInfo) {
  const { table, viewport, button, setCount } = view;
  const { height, clientHeight } = await layout(table);
  await viewport.hover();
  await table.page().mouse.wheel(0, -Math.round(250 * height - clientHeight / 2));
  await expect(button(250)).toBeInViewport();
  const y = async () => (await button(250).boundingBox())!.y;
  const before = await y();
  setCount(503);
  await expect(button(250).locator('../..')).toHaveAttribute('aria-rowindex', '255', { timeout: 8000 });
  expect(Math.abs(await y() - before)).toBeLessThan(1);
  await button(250).click();
  await expect(button(250)).toHaveAttribute('aria-current', 'true');
  setCount(3);
  await expect(table).toHaveAttribute('aria-rowcount', '4', { timeout: 8000 });
  await expect(table.locator('th')).toHaveCount(11);
  await expect(button(3)).toBeInViewport();
  await expect(button(1)).toBeInViewport();
  await expect(view.panel.locator('footer')).toContainText('3 次请求');
  const small = await capture(info, 'short', view);
  expect(small.mounted).toBe(3);
  expect(small.scrollHeight).toBe(small.clientHeight);
}

async function resizeHistory(view: History, info: TestInfo, size: number) {
  const { table, button, viewport } = view;
  const previous = await layout(table);
  await table.page().evaluate(fontSize => {
    localStorage.setItem('codex-switch:global-font-size', String(fontSize));
    window.dispatchEvent(new Event('codex-switch:gui-appearance-changed'));
  }, size);
  await expect.poll(async () => (await layout(table)).height).not.toBe(previous.height);
  await expect.poll(() => viewport.evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight))
    .toBeLessThanOrEqual(1);
  await expect(button(1)).toBeInViewport();
  await expect(button(1)).toBeFocused();
  const current = await capture(info, 'font-' + size, view);
  expect(Math.abs(current.scrollHeight - current.height * (limit + 1))).toBeLessThan(2);
}

test('hosted-web-resize preserves the selected request across font and viewport changes', async ({ page }, info) => {
  await preferences(page, 14, false);
  await page.setViewportSize({ width: 1440, height: 900 });
  const view = await history(page, 'hosted-web');
  await view.button(500).click();
  await page.keyboard.press('End');
  await expect(view.button(1)).toBeFocused();
  await resizeHistory(view, info, 24);
  await page.setViewportSize({ width: 920, height: 740 });
  await expect(view.button(1)).toBeInViewport();
  await resizeHistory(view, info, 12);
  await resizeHistory(view, info, 18);
  await expect(view.panel.getByText('demo-1', { exact: true })).toBeVisible();
});

async function checkColumnLanguages(page: Page, host: Host) {
  const table = page.getByRole('table').filter({ has: page.getByRole('button', { name: '#3', exact: true }) });
  await page.context().setOffline(true);
  const labels = new Set<string>();
  for (const language of ['en', 'ja', 'ru', 'zh']) {
    await page.evaluate(({ host, language }) => {
      const prefix = host === 'hosted-web' ? '' : 'fixture-';
      window.dispatchEvent(new CustomEvent(prefix + 'codex-switch:language-changed', { detail: language }));
    }, { host, language });
    await expect(page.locator('html')).toHaveAttribute('lang', new RegExp('^' + language));
    await expect(table).not.toContainText('providers.proxy.');
    const protocol = table.locator('th').nth(3);
    labels.add(await protocol.innerText());
    expect(await protocol.getAttribute('title')).toBeTruthy();
    await expect(table.getByText('WebSocket', { exact: true })).toBeVisible();
  }
  expect(labels.size).toBe(4);
}

for (const host of ['local', 'remote', 'hosted-web'] as const) {
  test(host + ' compares protocol and first token time in the list and inspector', async ({ page }, info) => {
    await page.setViewportSize({ width: 1760, height: 820 });
    await preferences(page, 14, false);
    const view = await history(page, host);
    const { table, panel, button, reads } = view;
    view.setCount(3);
    await expect(table).toHaveAttribute('aria-rowcount', '4', { timeout: 8000 });
    await expect(table.getByRole('columnheader', { name: '协议', exact: true })).toBeInViewport();
    await expect(table.getByRole('columnheader', { name: '首个 Token 时间' })).toBeInViewport();
    const row = (id: number) => button(id).locator('../..');
    await expect(row(3)).toContainText('WebSocket');
    await expect(row(3).locator('td').filter({ hasText: / (ms|s)$/ })).toHaveText(['292 ms', '3.06 s', '3.2 s']);
    await expect(row(3).getByText('3.06 s')).toHaveAttribute('title', '3061 ms');
    await expect(row(2)).toContainText('HTTP');
    await expect(row(2)).toContainText('410 ms');
    await expect(row(1).getByText('—', { exact: true })).toHaveCount(2);
    expect(reads).toEqual([]);
    await capture(info, 'columns', view);
    await button(3).click();
    await expect(panel.getByText('上游协议', { exact: true })).toBeVisible();
    await expect(panel.getByText('WebSocket', { exact: true })).toBeVisible();
    await capture(info, 'protocol', view);
    await panel.getByRole('tab', { name: '耗时' }).click();
    await expect(panel.getByText('3.06 s', { exact: true })).toBeVisible();
    await capture(info, 'timing', view);
    await page.keyboard.press('Escape');
    await expect(table.locator('th')).toHaveCount(11);
    await checkColumnLanguages(page, host);
  });
}

const appearances = [
  { dark: false, size: 14 }, { dark: true, size: 18 },
  { dark: true, size: 14 }, { dark: false, size: 18 },
];

for (const host of ['local', 'remote', 'hosted-web'] as const) for (const { dark, size } of appearances) {
  const label = [host, dark ? 'dark' : 'light', size].join('-');
  test(label + ' virtualizes the request table and inspector while polling', async ({ page }, info) => {
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.setViewportSize(size > 14 ? { width: 920, height: 820 } : { width: 1440, height: 900 });
    await preferences(page, size, dark);
    const view = await history(page, host);
    await checkList(view, info);
    await checkInspector(view, info);
    await checkRefresh(view, info);
    expect(errors).toEqual([]);
  });
}
