import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { networkInterfaces } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { chromium } from '@playwright/test';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';
import { hostedEventsFixture } from './hosted-ws-fixture.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const app = path.join(root, 'apps/desktop');
const output = path.join(root, '.codex-tmp/lan-parity/files-login-ui');
const lan = Object.values(networkInterfaces()).flat().find(item => item?.family === 'IPv4'
  && !item.internal && /^(10\.|192\.168\.)/.test(item.address))?.address;
assert.ok(lan, 'A real LAN address is required');
await mkdir(output, { recursive: true });
const calls = [], errors = [], external = [];
const events = hostedEventsFixture({ key: 'fixture-lan-key', onError: error => errors.push(String(error)) });
const settings = { codexHomes: [{ id: 'default', name: 'Fixture', path: 'C:/fixture', enabled: true }],
  providerGroups: [], accountGroups: [], themeColor: 'blue', nonProxyEnhancementsEnabled: true,
  codexUsageSummaryEnabled: true, autoDisableStatusCodes: [401, 403], networkProxy: { enabled: false } };
const loginStatus = { loginId: 'a'.repeat(32), status: 'waiting',
  authorizationUrl: 'https://claude.ai/oauth/authorize?state=fixture' };
function invoke(command, args) {
  if (command === 'codex_gui_devices') return { currentDeviceId: 'local', currentDevicePlatform: 'windows', devices: [] };
  if (command === 'agent_hub_local_agents') return false;
  if (command === 'get_cloud_client_updates' || command === 'browser_downloads' || command === 'agent_hub_terminal') return [];
  if (command === 'download_file_action' && args.request?.action === 'list') return [];
  if (command === 'set_download_watch') return events.watchDownloads(args);
  if (command === 'start_login') return { authUrl: 'https://example.invalid/never-open', port: 0 };
  if (command === 'start_web_session_login') return null;
  if (command === 'open_claude_authorization') return !args.privateMode;
  if (command === 'claude_account_request') return args.request?.action === 'start' ? loginStatus : [];
  if (command === 'get_app_info') return { version: 'fixture', codexHome: 'C:/fixture', accountsDir: 'C:/fixture' };
  if (command === 'get_app_settings') return settings;
  if (command === 'get_cloud_auth_state') return { authenticated: false, baseUrl: '', userEmail: null };
  if (command === 'fetch_cloud_announcement') return null;
  if (command === 'get_codex_connection_status') return { state: 'disconnected' };
  if (command === 'get_local_proxy_status') return { running: false, port: 18080, accountIds: [], activeAccountIds: [],
    requestCount: 0, sessionCount: 0, routingRules: [], hasLanApiKey: false };
  if (command === 'set_gui_tool_watch') return events.watch(args, input => {
    if (input.operation === 'codexConnection') return { state: 'disconnected' };
    if (input.operation === 'claudeLogin' && input.loginId === loginStatus.loginId) return loginStatus;
  });
  if (command === 'codex_gui_request') return { data: [], nextCursor: null };
  if (command.startsWith('list_') || command.startsWith('browse_') || command.startsWith('fetch_cloud_')
    || ['codex_gui_connect', 'get_codex_thread_tags'].includes(command)) return [];
  return {};
}
const server = await createServer({ root: app, configFile: path.join(app, 'scripts/vite.config.ts'),
  server: { host: '0.0.0.0', port: 0, strictPort: false, hmr: false },
  plugins: [{ name: 'login-fixture',
    transformIndexHtml: html => html.replace('<head>', '<head><meta name="codex-switch-runtime" content="hosted">'),
    configureServer(vite) { vite.middlewares.use(async (request, response, next) => {
      if (request.url !== '/__codex_switch__/api/invoke') { next(); return; }
      try {
        let body = ''; for await (const chunk of request) body += chunk;
        const { command, args } = JSON.parse(body); calls.push({ command, args });
        assert.equal(request.headers['x-api-key'], 'fixture-lan-key');
        response.setHeader('Content-Type', 'application/json');
        response.end(JSON.stringify({ ok: true, result: invoke(command, args) }));
      } catch (error) { errors.push(String(error)); response.statusCode = 500; response.end(); }
    }); },
  }],
});
await server.listen();
const stop = events.attach(server.httpServer);
const origin = `http://${lan}:${server.httpServer.address().port}`;
let browser, page;
async function screenshot(name) {
  await page.waitForTimeout(350);
  await page.screenshot({ path: path.join(output, name + '.png'), fullPage: true, animations: 'disabled' });
}
async function chooseAccount(source = 'Codex') {
  await page.getByRole('button', { name: /添加第一个账户/ }).click();
  await page.getByRole('menuitem').filter({ hasText: source }).click();
}
try {
  browser = await chromium.launch(testBrowserLaunchOptions());
  const context = await browser.newContext({ viewport: { width: 1440, height: 960 }, locale: 'zh-CN' });
  await context.addInitScript(() => {
    localStorage.setItem('codex-switch:hosted-web-api-key', 'fixture-lan-key');
    localStorage.setItem('codex-switch:language', 'zh');
  });
  await context.route('**/*', route => {
    const requestUrl = new URL(route.request().url());
    if (requestUrl.origin === origin) return route.continue();
    external.push(requestUrl.origin); return route.abort();
  });
  page = await context.newPage(); page.on('pageerror', error => errors.push(error.stack ?? error.message));
  await page.goto(origin, { waitUntil: 'domcontentloaded', timeout: 120_000 });
  await page.getByRole('button', { name: '账户管理', exact: true }).click();
  await chooseAccount();
  await page.getByText('登录页面将在运行 Remote AI 的电脑上打开。', { exact: false }).waitFor();
  await screenshot('hosted-http-login-choices');
  await page.getByRole('button', { name: /在客户端浏览器中登录/ }).click();
  await page.getByRole('dialog').waitFor(); await screenshot('hosted-http-browser-confirm');
  const before = calls.filter(call => call.command === 'start_login').length;
  await page.getByRole('dialog').getByRole('button', { name: '无痕模式', exact: true }).click();
  await page.getByText(/登录页面已在客户端打开/).waitFor();
  assert.equal(calls.filter(call => call.command === 'start_login').length, before + 1);
  assert.deepEqual(calls.find(call => call.command === 'start_login').args, { embedded: false, privateMode: true });
  await screenshot('hosted-http-login-started');
  await chooseAccount();
  await page.getByRole('button', { name: /在客户端打开 ChatGPT 登录/ }).click();
  await page.getByRole('dialog').waitFor(); await screenshot('hosted-http-web-session-confirm');
  await page.getByRole('dialog').getByRole('button', { name: /继续登录/ }).click();
  await page.getByText(/登录页面已在客户端打开/).waitFor();
  assert.ok(calls.some(call => call.command === 'start_web_session_login'));
  await chooseAccount();
  await page.getByRole('button', { name: /在客户端登录窗口中登录/ }).click();
  await page.getByText(/登录页面已在客户端打开/).waitFor();
  assert.ok(calls.some(call => call.command === 'start_login' && call.args.embedded));
  await chooseAccount('Claude Code');
  await page.getByRole('button', { name: /浏览器授权码登录/ }).click();
  await page.getByText(/再将授权码粘贴到此页面/).waitFor();
  await screenshot('hosted-http-claude-browser-confirm');
  await page.getByRole('dialog').last().getByRole('button', { name: '无痕窗口', exact: true }).click();
  await page.getByText(/并在那里粘贴此授权链接/).waitFor();
  await screenshot('hosted-http-claude-private-manual');
  assert.ok(calls.some(call => call.command === 'open_claude_authorization' && call.args.privateMode));
  assert.equal(context.pages().length, 1);
  await page.getByRole('dialog').first().getByRole('button', { name: 'Close', exact: true }).click();
  await page.setViewportSize({ width: 900, height: 800 });
  await page.evaluate(() => {
    localStorage.setItem('codex-switch:global-font-size', '20'); localStorage.setItem('codex-switch:theme-mode', 'dark');
  });
  await page.reload({ waitUntil: 'domcontentloaded', timeout: 120_000 });
  await page.getByRole('button', { name: '账户管理', exact: true }).click(); await chooseAccount();
  await screenshot('hosted-http-login-narrow-enlarged');
  assert.equal(await page.evaluate(() => isSecureContext), false);
  assert.ok(events.stats.gui >= 2, 'the reloaded page subscribes again');
  assert.equal(events.stats.rejected, 0);
  assert.ok(calls.some(call => call.command === 'set_gui_tool_watch' && call.args.input?.operation === 'claudeLogin'));
  assert.ok(!calls.some(call => ['codex_gui_events', 'hosted_backend_events'].includes(call.command)
    || call.command === 'claude_account_request' && call.args.request?.action === 'poll'));
  assert.deepEqual(external, []); assert.deepEqual(errors, []);
  await writeFile(path.join(output, 'evidence.json'), JSON.stringify({ origin,
    secureContext: false, calls: calls.filter(call => /login|authorization/.test(call.command)), external, errors,
    push: events.stats }, null, 2));
  console.log(JSON.stringify({ origin, screenshots: output, external, errors }));
  await context.close();
} catch (error) {
  if (page) { await screenshot('failure'); await writeFile(path.join(output, 'failure.txt'),
    String(error) + '\n' + JSON.stringify({ errors, external, commands: calls.map(call => call.command), push: events.stats })
      + '\n' + await page.locator('body').innerText()); }
  throw error;
} finally { await browser?.close(); stop(); await server.close(); }
