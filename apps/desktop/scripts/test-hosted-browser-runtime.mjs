import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';
import { hostedEventsFixture } from './hosted-ws-fixture.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const dist = path.join(root, 'apps/desktop/dist');
const output = path.join(root, '.codex-tmp/agenthub-bridge-ui');
const key = 'fixture-lan-key';
const events = hostedEventsFixture({ key });
const calls = [];
const settings = { codexHomes: [{ id: 'default', name: 'Fixture', path: 'C:/fixture', enabled: true }],
  providerGroups: [], accountGroups: [], themeColor: 'blue', nonProxyEnhancementsEnabled: true,
  codexUsageSummaryEnabled: true, autoDisableStatusCodes: [401, 403], networkProxy: { enabled: false } };

function invoke(command, args) {
  if (command === 'codex_gui_devices') return { currentDeviceId: 'local', currentDevicePlatform: 'windows', devices: [] };
  if (command === 'agent_hub_local_agents') return false;
  if (command === 'get_cloud_client_updates' || command === 'browser_downloads' || command === 'agent_hub_terminal') return [];
  if (command === 'download_file_action' && args.request?.action === 'list') return [];
  if (command === 'set_download_watch') return events.watchDownloads(args);
  if (command === 'get_app_info') return { version: 'fixture', codexHome: 'C:/fixture', accountsDir: 'C:/fixture' };
  if (command === 'get_app_settings') return settings;
  if (command === 'get_cloud_auth_state') return { authenticated: false, baseUrl: '', userEmail: null };
  if (command === 'fetch_cloud_announcement') return null;
  if (command === 'get_codex_connection_status') return { state: 'disconnected' };
  if (command === 'get_local_proxy_status') return { running: false, port: 18080, accountIds: [], activeAccountIds: [],
    requestCount: 0, sessionCount: 0, routingRules: [], hasLanApiKey: false };
  if (command === 'codex_gui_cli_status') return { version: '0.162.1', release: null };
  if (command === 'cli_gui_request') return args.request.action === 'status'
    ? { status: 'missing', version: 'fixture' } : [];
  if (command === 'codex_gui_account_selection') return { kind: 'none' };
  if (command === 'codex_gui_queue_read') return { revision: 0, threads: {} };
  if (command === 'codex_gui_model_settings') return { threadId: args.threadId ?? null, selection: null, revision: 0 };
  if (command === 'set_gui_tool_watch') return events.watch(args, input =>
    input.operation === 'codexConnection' ? { state: 'disconnected' } : undefined);
  if (command === 'codex_gui_request') {
    if (args.request.operation === 'plugins') return { data: { marketplaces: [], marketplaceLoadErrors: [] } };
    if (args.request.operation === 'recoveryList') return { data: { batchId: 'fixture', candidates: [] } };
    return { data: { data: [], nextCursor: null } };
  }
  if (command.startsWith('list_') || command.startsWith('browse_') || command.startsWith('fetch_cloud_')
    || ['codex_gui_connect', 'get_codex_thread_tags'].includes(command)) return [];
  return {};
}

const mime = { '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.html': 'text/html; charset=utf-8', '.woff2': 'font/woff2' };
const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url, 'http://fixture');
    if (url.pathname === '/__codex_switch__/api/invoke') {
      response.setHeader('Content-Type', 'application/json');
      let body = ''; for await (const chunk of request) body += chunk;
      const { command, args = {} } = JSON.parse(body);
      const authorized = request.headers['x-api-key'] === key;
      calls.push({ command, authorized });
      response.statusCode = authorized ? 200 : 401;
      response.end(JSON.stringify(authorized ? { ok: true, result: invoke(command, args) } : { ok: false }));
      return;
    }
    const filename = path.resolve(dist, '.' + decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname));
    if (!filename.startsWith(dist + path.sep)) { response.writeHead(404).end(); return; }
    let data = await readFile(filename);
    if (filename.endsWith('index.html')) data = data.toString('utf8')
      .replace('<head>', '<head><meta name="codex-switch-runtime" content="hosted">');
    response.setHeader('Content-Type', mime[path.extname(filename)] ?? 'application/octet-stream');
    response.setHeader('Cache-Control', 'no-store');
    response.end(data);
  } catch { response.writeHead(404).end(); }
});
await mkdir(output, { recursive: true });
const stop = events.attach(server);
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;

async function scenario(browser, { embedded, mode, width, fontSize }) {
  const errors = [], external = [];
  const start = calls.length;
  const before = { ...events.stats };
  const context = await browser.newContext({ viewport: { width, height: 900 }, locale: 'en-US' });
  await context.addInitScript(({ embedded, mode, fontSize }) => {
    localStorage.setItem('codex-switch:language', 'en');
    localStorage.setItem('codex-switch:theme-mode', mode);
    localStorage.setItem('codex-switch:global-font-size', String(fontSize));
    window.__unexpectedNativeCalls = [];
    if (embedded) {
      Object.defineProperty(window, 'isTauri', { value: true });
      Object.defineProperty(window, '__TAURI_INTERNALS__', { value: {
        invoke: command => {
          window.__unexpectedNativeCalls.push(command);
          return Promise.reject(new Error(`Command ${command} not allowed by ACL`));
        },
      } });
    }
  }, { embedded, mode, fontSize });
  await context.route('**/*', route => {
    if (new URL(route.request().url()).origin === origin) return route.continue();
    external.push(route.request().url()); return route.abort();
  });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.stack ?? error.message));
  const label = `${embedded ? 'embedded-compatibility' : 'browser'}-${mode}-${fontSize}px`;
  try {
    await page.goto(`${origin}/?page=codexGui`);
    const input = page.locator('.hosted-web-api-key-modal input[type=password]');
    await input.waitFor();
    await page.waitForTimeout(350);
    await page.screenshot({ path: path.join(output, `${label}-key.png`), animations: 'disabled' });
    await input.fill(key); await input.press('Enter');
    await input.waitFor({ state: 'hidden' });
    await page.locator('.cli-gui-codex-content').waitFor();
    await page.waitForTimeout(1000);
    assert.ok(calls.slice(start).some(call => call.command === 'codex_gui_cli_status' && call.authorized));
    assert.ok(calls.slice(start).some(call => call.command === 'list_accounts' && call.authorized));
    assert.ok(events.stats.gui > before.gui, 'no GUI WebSocket authenticated after key entry');
    assert.ok(events.stats.events > before.events, 'no scoped watch event reached the GUI socket');
    assert.ok(!calls.slice(start).some(call => ['codex_gui_events', 'hosted_backend_events'].includes(call.command)));
    assert.deepEqual(await page.evaluate(() => window.__unexpectedNativeCalls), []);
    assert.doesNotMatch(await page.locator('body').innerText(), /not allowed by ACL/);
    assert.deepEqual(errors, []); assert.deepEqual(external, []);
    await page.screenshot({ path: path.join(output, `${label}-ready.png`), animations: 'disabled' });
    return { label, commands: [...new Set(calls.slice(start).map(call => call.command))], errors, external,
      guiConnections: events.stats.gui - before.gui, events: events.stats.events - before.events };
  } catch (error) {
    await page.screenshot({ path: path.join(output, `${label}-failure.png`) });
    await writeFile(path.join(output, `${label}-failure.json`), JSON.stringify({ error: String(error),
      errors, external, calls: calls.slice(start), text: await page.locator('body').innerText() }, null, 2));
    throw error;
  } finally { await context.close(); }
}

if (process.argv.includes('--serve')) {
  console.log(JSON.stringify({ origin, url: `${origin}/?page=codexGui`, key }));
} else {
  let browser;
  try {
    browser = await chromium.launch(testBrowserLaunchOptions());
    const reports = [];
    for (const options of [{ embedded: false, mode: 'light', width: 1440, fontSize: 14 },
      { embedded: true, mode: 'light', width: 1440, fontSize: 14 },
      { embedded: true, mode: 'dark', width: 900, fontSize: 20 }]) reports.push(await scenario(browser, options));
    await writeFile(path.join(output, 'verification.json'), JSON.stringify(reports, null, 2));
    console.log(JSON.stringify({ reports, screenshots: output }));
  } finally { await browser?.close(); stop(); server.close(); }
}
