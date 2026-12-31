import type { Page } from '@playwright/test';
import { hostedEventsFixture } from '../scripts/hosted-ws-fixture.mjs';
import { cloudStorage, enterDiscovery, startDesktop } from './mind-map-support';

export type Host = 'local' | 'remote' | 'hosted-web';
type Input = { operation: string; sessionId?: string; limit?: number; source?: string };
type Watch = { watchId: string; input: Input | null };

export async function openDiagnostics(page: Page, host: Host, invoke: (command: string, args: unknown) => unknown,
  entry: 'default' | 'sidebar' = 'default') {
  const events = hostedEventsFixture();
  const subscriptions = new Map<string, Input>();
  function read(input: Input) {
    if (input.operation === 'proxySessions') return invoke('list_proxy_sessions', {});
    if (input.operation === 'proxyRequests') {
      return invoke('list_proxy_session_requests', { sessionId: input.sessionId, view: 'summary' });
    }
    if (input.operation === 'errorLogs') return invoke('list_error_logs', {
      source: input.source, limit: input.limit, pagination: { page: 1, snapshotId: null },
    });
  }
  const dispatch = (watchId: string, data: unknown) => page.evaluate(detail => {
    window.dispatchEvent(new CustomEvent('fixture-gui-tool-updated', { detail }));
  }, data === undefined ? { watchId, unavailable: true } : { watchId, data });
  const pushRequests = async (sessionId: string) => {
    const sessions = read({ operation: 'proxySessions' });
    const data = read({ operation: 'proxyRequests', sessionId });
    if (host === 'hosted-web') {
      events.pushWatch('proxySessions', sessions);
      events.pushWatch('proxyRequests', data);
      return;
    }
    for (const [watchId, input] of subscriptions) {
      if (input.operation === 'proxySessions') await dispatch(watchId, sessions);
      if (input.operation === 'proxyRequests' && input.sessionId === sessionId) await dispatch(watchId, data);
    }
  };
  if (host === 'hosted-web') {
    await events.route(page);
    await page.route('**/__codex_switch__/api/invoke', async route => {
      const { command, args } = route.request().postDataJSON();
      try {
        let result: unknown;
        if (command === 'set_gui_tool_watch') events.watch(args, read);
        else if (command === 'set_download_watch') events.watchDownloads(args);
        else if (command === 'get_cloud_client_updates') result = [];
        else result = await invoke(command, args);
        return route.fulfill({ json: { ok: true, result } });
      } catch (error) {
        return route.fulfill({ json: { ok: false, error: String(error) } });
      }
    });
    if (entry === 'default') {
      await page.goto('/e2e/error-diagnostics-harness.html?logs');
      return pushRequests;
    }
    await page.route('**/index.html', async route => {
      const response = await route.fetch();
      const marker = '<meta name="codex-switch-runtime" content="hosted">';
      const body = (await response.text()).replace('<head>', '<head>' + marker);
      await route.fulfill({ response, body });
    });
    await page.goto('/index.html', { waitUntil: 'domcontentloaded' });
  } else {
    await startDesktop(page, { ...cloudStorage(), accountHost(command, args) {
      if (command !== 'set_gui_tool_watch') return invoke(command, args);
      const { watchId, input } = args as Watch;
      if (!input) { subscriptions.delete(watchId); return null; }
      subscriptions.set(watchId, input);
      return dispatch(watchId, read(input));
    } }, () => ({}));
    await enterDiscovery(page, host);
  }
  const parent = entry === 'sidebar' ? page.locator('.sidebar-tabs') : page.getByRole('group', { name: '日志诊断' });
  await parent.getByRole('button', { name: '日志诊断', exact: true }).click();
  return pushRequests;
}
