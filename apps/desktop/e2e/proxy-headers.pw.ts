import { expect, test, type Page } from '@playwright/test';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';
import { preferences } from './mind-map-support';
import { openDiagnostics, type Host } from './proxy-session-support';
import type { ProxySessionHeaders } from '../src/types';

test.use({ launchOptions: testBrowserLaunchOptions({ args: ['--enable-caret-browsing'] }) });

const session = {
  id: '019ff4a6-5e56-72e2-ba68-6428eeab9b36', title: '检查流式响应', client: 'codex_switch_gui',
  connectedAt: 1_797_660_340, lastSeenAt: 1_797_660_420, activeRequests: 1, requestCount: 3,
  totalTokens: 28_420, inputTokens: 26_306, outputTokens: 2114, reasoningTokens: 347, cachedTokens: 6500,
};
const http = { method: 'POST', path: '/v1/responses', clientAddress: '127.0.0.1:55994',
  requestHeaders: [['Content-Type', 'application/json']], responseHeaders: [['Content-Type', 'text/event-stream']] };
const base = {
  startedAt: session.lastSeenAt - 3, model: 'gpt-5.6-sol', serviceTier: 'default', reasoningEffort: 'high',
};
const clientFields: ProxySessionHeaders['requestHeaders'] = [
  ['Host', '127.0.0.1:12345'], ['User-Agent', 'codex_cli_rs/0.150.0'], ['Accept', 'text/event-stream'],
  ['Authorization', 'Bearer demo-client-token'], ['Cookie', 'locale=zh; session=example'],
  ['Content-Type', 'application/json; charset=utf-8'], ['Content-Length', '2770064'], ['Thread-Id', session.id],
];
const details: ProxySessionHeaders = {
  requestHeaders: clientFields,
  responseHeaders: [['Server', 'tiny-http (Rust)'], ['Date', new Date(base.startedAt * 1000).toUTCString()],
    ['Content-Type', 'text/event-stream; charset=utf-8'], ['Transfer-Encoding', 'chunked']],
  upstream: [{
    statusCode: 200,
    requestHeaders: [['Accept', 'text/event-stream'], ['User-Agent', 'codex_cli_rs/0.150.0'],
      ['Authorization', 'Bearer demo-provider-' + '0123456789abcdef'.repeat(9)], ['X-API-Key', 'demo-api-key'],
      ['Host', 'api.example.test'], ['Accept-Encoding', 'gzip'],
      ['Content-Type', 'application/json'], ['Content-Length', '2770146']],
    responseHeaders: [['Content-Type', 'text/event-stream'], ['Cache-Control', 'no-cache'],
      ['X-Request-Id', 'req_36da-616c-4d4c'], ['X-RateLimit-Remaining-Requests', '47'],
      ['Set-Cookie', 'language=zh; Path=/'], ['Set-Cookie', 'region=demo; HttpOnly; Secure']],
  }],
};

const redirected: ProxySessionHeaders = {
  requestHeaders: clientFields,
  responseHeaders: [['Content-Type', 'application/json'], ['Content-Length', '84']],
  upstream: [
    { statusCode: 307, requestHeaders: [['Host', 'api.example.test'], ['Authorization', 'Bearer demo-original']],
      responseHeaders: [['Location', 'https://regional.example.test/v1/responses']] },
    { statusCode: 502, requestHeaders: [['Host', 'regional.example.test'], ['Accept', 'text/event-stream']],
      responseHeaders: [['Content-Type', 'application/json'], ['X-Request-Id', 'req_regional']] },
  ],
};

async function fixture(page: Page, host: Host) {
  let snapshots = 0;
  let reads = 0;
  let received = false;
  let unavailable = true;
  function invoke(command: string, input: unknown) {
    if (command === 'list_error_logs') return { entries: [], total: 0, page: 1, hasMore: false, snapshotId: null };
    if (command === 'list_proxy_sessions') return [session];
    if (command === 'list_proxy_session_requests') {
      snapshots++;
      const response = received ? { statusCode: 200, statusText: 'OK', firstResponseTimeMs: 184 } : {};
      return [
        { ...base, ...response, id: 3, http: { ...http, headerRevision: received ? 4 : 1 } },
        { ...base, id: 2, statusCode: 200, statusText: 'OK', responseTimeMs: 950, http },
        { ...base, id: 1, statusCode: 502, responseTimeMs: 800, http: { ...http, headerRevision: 2 } },
      ];
    }
    if (command === 'get_proxy_session_headers') {
      const args = input as { sessionId: string; requestId: number };
      reads++;
      expect(args.sessionId).toBe(session.id);
      if (args.requestId === 1) {
        if (!unavailable) return redirected;
        unavailable = false;
        throw new Error('private test failure');
      }
      expect(args.requestId).toBe(3);
      return received ? details : { requestHeaders: clientFields, responseHeaders: [], upstream: [] };
    }
  }
  const push = await openDiagnostics(page, host, invoke);
  return { snapshots: () => snapshots, reads: () => reads, receive: () => { received = true; return push(session.id); } };
}

async function showRedirectsAfterRetry(page: Page) {
  const panel = page.getByRole('complementary', { name: /请求详情/ });
  await panel.getByRole('alert').getByRole('button', { name: /刷\s*新/ }).click();
  const sections = panel.locator('details');
  await expect(sections).toHaveCount(7);
  await expect(panel.getByRole('alert')).toHaveCount(0);
  for (const index of [0, 1, 2]) await sections.nth(index).locator('summary').click();
  await expect(sections.nth(3).locator('summary')).toContainText(/#1.*307/);
  await expect(sections.nth(4)).toContainText('Bearer demo-original');
  await expect(sections.nth(5).locator('summary')).toContainText(/#2.*502/);
  await expect(sections.nth(6)).toContainText('regional.example.test');
  await expect(sections.nth(6)).not.toContainText('Authorization');
}

for (const host of ['local', 'hosted-web'] as const) {
  test(host + ' changes all four languages offline without fetching credentials again', async ({ page }, info) => {
    await preferences(page, 14, false);
    const api = await fixture(page, host);
    api.receive();
    await page.getByText('代理日志', { exact: true }).click();
    await page.getByRole('button', { name: '查看详情' }).click();
    await page.getByRole('button', { name: '#3' }).click();
    const panel = page.locator('aside').filter({ hasText: 'Bearer demo-client-token' });
    const groups = panel.locator('summary');
    await expect(groups).toHaveCount(5);
    await groups.first().click();
    await groups.nth(1).click();
    await groups.nth(2).click();
    await page.context().setOffline(true);
    const labels = new Set<string>();
    const logLabels = new Set<string>();
    for (const language of ['en', 'ja', 'ru', 'zh']) {
      await page.evaluate(({ host, language }) => {
        const prefix = host === 'local' ? 'fixture-' : '';
        window.dispatchEvent(new CustomEvent(prefix + 'codex-switch:language-changed', { detail: language }));
      }, { host, language });
      await expect(page.locator('html')).toHaveAttribute('lang', new RegExp('^' + language));
      const selected = page.locator('.topbar').getByRole('radio', { checked: true }).locator('..');
      await expect(selected).not.toContainText('nav.proxySessions');
      logLabels.add(await selected.innerText());
      await expect(panel).not.toContainText('providers.proxy.');
      await expect(panel.getByText('demo-api-key', { exact: true })).toBeVisible();
      labels.add((await groups.allTextContents()).slice(-2).join(' '));
      await page.screenshot({ path: info.outputPath(host + '-' + language + '.png'),
        animations: 'disabled', caret: 'initial' });
    }
    expect(labels.size).toBe(4);
    expect(logLabels.size).toBe(4);
    expect(api.reads()).toBe(1);
  });
}

for (const host of ['local', 'remote', 'hosted-web'] as const) for (const dark of [false, true]) {
  const label = host + (dark ? '-dark-large' : '-light');
  test(label + ' displays complete fields on demand as snapshots arrive', async ({ page }, info) => {
    const capture = (state: string) => page.screenshot({ path: info.outputPath(`${label}-${state}.png`),
      animations: 'disabled', caret: 'initial' });
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => {
      if (/same key|unique "key"/.test(message.text())) errors.push(message.text());
    });
    await page.setViewportSize(dark ? { width: 920, height: 820 } : { width: 1520, height: 1000 });
    await preferences(page, dark ? 18 : 14, dark);
    const api = await fixture(page, host);
    await page.getByText('代理日志', { exact: true }).click();
    await page.getByRole('button', { name: '查看详情' }).click();
    const panel = page.getByRole('complementary', { name: /请求详情/ });
    await expect(panel.getByRole('button', { name: '#3' })).toBeVisible();
    expect(api.reads()).toBe(0);
    await panel.getByRole('button', { name: '#3' }).click();
    const token = panel.getByText('Bearer demo-client-token', { exact: true });
    await expect(token).toBeVisible();
    await expect(token).toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
    const rowSize = await panel.locator('td').first().evaluate(node => getComputedStyle(node).fontSize);
    await expect(token).toHaveCSS('font-size', rowSize);
    if (dark) expect(parseFloat(rowSize)).toBeGreaterThan(12);
    else expect(rowSize).toBe('12px');
    await expect(panel.locator('summary')).toHaveCount(2);
    await capture('pending');
    await api.receive();
    await expect(panel.getByText('200 OK', { exact: true })).toBeVisible({ timeout: 10_000 });
    await expect(panel.locator('summary')).toHaveCount(5);
    await expect(panel.locator('dt').filter({ hasText: /^Set-Cookie$/ })).toHaveCount(2);
    await expect(panel.getByText('region=demo; HttpOnly; Secure')).toBeVisible();
    expect(api.reads()).toBe(2);
    const general = panel.locator('summary').first();
    await general.click();
    await capture('client');
    const scroll = general.locator('../..');
    await scroll.hover();
    await page.mouse.wheel(0, 5000);
    await expect(panel.getByText('2770146')).toBeInViewport();
    const longValue = panel.getByText(/^Bearer demo-provider-/);
    await longValue.selectText();
    expect(await page.evaluate(() => window.getSelection()?.toString())).toBe(details.upstream[0].requestHeaders[2][1]);
    await page.evaluate(() => window.getSelection()?.removeAllRanges());
    await expect.poll(() => scroll.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await capture('upstream');
    const previous = api.snapshots();
    await api.receive();
    expect(api.snapshots()).toBe(previous + 1);
    expect(api.reads()).toBe(2);
    await panel.getByRole('button', { name: '#2' }).click();
    await expect(panel.getByText(/这条旧记录/)).toBeVisible();
    await expect(token).toHaveCount(0);
    await capture('legacy');
    await panel.getByRole('button', { name: '#1' }).click();
    await expect(panel.getByText(/暂时无法读取完整标头/)).toBeVisible();
    await expect(panel).not.toContainText('private test failure');
    await capture('unavailable');
    await showRedirectsAfterRetry(page);
    await capture('redirects');
    if (host === 'remote') {
      await page.locator('.app-sidebar').getByRole('button', { name: 'Agent Hub', exact: true }).click();
      await expect(page.getByRole('button', { name: '切换主机：Office PC' })).toBeVisible();
    }
    expect(errors).toEqual([]);
  });
}
