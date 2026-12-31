import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { networkInterfaces } from 'node:os';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { chromium } from '@playwright/test';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';
import { hostedEventsFixture } from './hosted-ws-fixture.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const dist = path.join(root, 'apps/desktop/dist');
const output = path.join(root, '.codex-tmp/lan-parity/files-ui');
const lanIp = Object.values(networkInterfaces()).flat().find(address => address?.family === 'IPv4'
  && !address.internal && /^(10\.|192\.168\.)/.test(address.address))?.address;
assert.ok(lanIp);
await mkdir(output, { recursive: true });
const requests = [];
const errors = [];
const events = hostedEventsFixture({ key: 'file-transfer-fixture', onError: error => errors.push(String(error)) });
const downloads = new Map();
const fileRequests = [];
const settings = { codexHomes: [{ id: 'default', name: 'Fixture', path: 'C:/fixture', enabled: true }],
  providerGroups: [], accountGroups: [], themeColor: 'blue', nonProxyEnhancementsEnabled: true,
  codexUsageSummaryEnabled: true, autoDisableStatusCodes: [401, 403], networkProxy: { enabled: false } };
const skin = { supported: true, available: true, restartRequired: false, platform: 'windows', installed: false,
  runtimeInstalled: true, session: 'ready', savedThemes: [], activeThemeId: null };
const emptyList = new Set(['list_accounts', 'list_providers', 'list_aggregate_apis', 'list_proxy_sessions',
  'list_device_groups', 'list_port_mappings', 'list_downloads', 'codex_gui_connect', 'get_codex_thread_tags',
  'fetch_cloud_notifications', 'fetch_cloud_faqs', 'fetch_cloud_home_presets']);

function invoke(command, args) {
  if (command === 'codex_gui_devices') return { currentDeviceId: 'local', currentDevicePlatform: 'windows', devices: [] };
  if (command === 'agent_hub_local_agents') return false;
  if (command === 'get_cloud_client_updates' || command === 'browser_downloads' || command === 'agent_hub_terminal') return [];
  if (command === 'download_file_action' && args.request?.action === 'list') return [];
  if (command === 'set_download_watch') return events.watchDownloads(args);
  if (emptyList.has(command) || command.startsWith('list_')) return [];
  if (command === 'get_app_info') return { version: 'fixture', codexHome: 'C:/fixture', accountsDir: 'C:/fixture/accounts' };
  if (command === 'get_app_settings') return settings;
  if (command === 'get_cloud_auth_state') return { authenticated: false, baseUrl: '', userEmail: null };
  if (command === 'fetch_cloud_announcement') return null;
  if (command === 'get_codex_connection_status') return { state: 'disconnected' };
  if (['browse_codex_threads', 'browse_codex_thread_bin', 'measure_codex_thread_tokens'].includes(command)) return [];
  if (command === 'get_local_proxy_status') return { running: false, port: 18080, accountIds: [], activeAccountIds: [],
    requestCount: 0, sessionCount: 0, routingRules: [], hasLanApiKey: false };
  if (command === 'set_gui_tool_watch') return events.watch(args, input =>
    input.operation === 'codexConnection' ? { state: 'disconnected' } : undefined);
  if (command === 'codex_gui_request') return { data: [], nextCursor: null };
  if (command === 'claude_account_request') return args.request?.action === 'list' ? [] : {};
  if (command === 'get_dream_skin_status') return skin;
  if (command === 'get_dream_skin_resources_status') return { phase: 'ready', installed: true };
  if (command === 'get_dream_skin_market') return { themes: [] };
  if (command === 'get_dream_skin_community_page') return { items: [], total: 0, hasMore: false };
  if (command === 'scan_codex_threads' || command === 'inspect_codex_thread_index') return { items: [], total: 0 };
  return {};
}

function json(response, value) {
  response.writeHead(200, { 'Content-Type': 'application/json' }); response.end(JSON.stringify(value));
}

async function transfer(request, response) {
  const route = request.url.slice('/__codex_switch__/files/'.length);
  fileRequests.push(route);
  if (route.startsWith('download/')) {
    const filename = downloads.get(route);
    if (!filename) { response.writeHead(404); response.end(); return; }
    downloads.delete(route);
    response.writeHead(200, { 'Content-Type': 'application/octet-stream',
      'Content-Disposition': `attachment; filename="${filename}"` }); response.end('fixture'); return;
  }
  for await (const part of request) { assert.ok(part.length); }
  if (route.startsWith('export/') || route === 'specialized/thread-export') {
    const filename = route === 'export/diagnostics' ? 'diagnostics.jsonl' : 'backup.cs';
    const download = `download/${randomBytes(32).toString('hex')}/file`;
    downloads.set(download, filename);
    json(response, { filename, downloadPath: `/__codex_switch__/files/${download}` }); return;
  }
  if (route === 'specialized/thread-preview') {
    json(response, { packageVersion: 1, totalCount: 1, readyCount: 1, totalSizeBytes: 1024,
      items: [{ sessionId: 'fixture-session', title: 'LAN HTTP file transfer', cwd: 'C:/fixture',
        sizeBytes: 1024, status: 'ready', updatedAt: 1796000000 }] }); return;
  }
  if (route === 'specialized/dream-skin') { json(response, skin); return; }
  json(response, { imported: 0, providersImported: 0, aggregatesImported: 0, accountIds: [], providerIds: [] });
}

async function serve(request, response) {
  if (request.url.startsWith('/__codex_switch__/files/')) { await transfer(request, response); return; }
  if (request.url === '/__codex_switch__/api/invoke') {
    assert.equal(request.headers['x-api-key'], 'file-transfer-fixture');
    let body = ''; for await (const part of request) body += part;
    const { command, args } = JSON.parse(body);
    requests.push(command);
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ ok: true, result: invoke(command, args) })); return;
  }
  if (request.url.startsWith('/__codex_switch__/')) {
    response.writeHead(404); response.end(); return;
  }
  const relative = decodeURIComponent(request.url.split('?')[0]).slice(1) || 'index.html';
  const filename = path.resolve(dist, relative);
  if (!filename.startsWith(dist + path.sep)) { response.writeHead(403); response.end(); return; }
  try {
    let bytes = await readFile(filename);
    if (relative === 'index.html') bytes = Buffer.from(bytes.toString().replace('<head>',
      '<head><meta name="codex-switch-runtime" content="hosted">'));
    const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };
    response.writeHead(200, { 'Content-Type': mime[path.extname(filename)] ?? 'application/octet-stream' });
    response.end(bytes);
  } catch { response.writeHead(404); response.end(); }
}

const server = createServer((request, response) => {
  void serve(request, response).catch(error => { errors.push(String(error)); response.destroy(); });
});
const stop = events.attach(server);
await new Promise(resolve => server.listen(0, '0.0.0.0', resolve));
let browser;
let page;
try {
  browser = await chromium.launch(testBrowserLaunchOptions());
  const context = await browser.newContext({ viewport: { width: 1440, height: 960 }, locale: 'zh-CN' });
  await context.addInitScript(() => {
    localStorage.setItem('codex-switch:hosted-web-api-key', 'file-transfer-fixture');
    localStorage.setItem('codex-switch:language', 'zh');
  });
  page = await context.newPage();
  page.on('pageerror', error => errors.push(error.stack ?? error.message));
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    return url.hostname === lanIp ? route.continue() : route.abort();
  });
  await page.goto(`http://${lanIp}:${server.address().port}`, { waitUntil: 'load' });
  await page.getByRole('button').first().waitFor();
  await page.getByRole('button', { name: '账户管理', exact: true }).click();
  await page.getByRole('button', { name: '文件', exact: true }).click();
  await page.getByRole('menuitem', { name: '导入备份', exact: true }).waitFor();
  await page.screenshot({ path: path.join(output, 'hosted-http-account-file-menu.png'), fullPage: true, animations: 'disabled' });
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('menuitem', { name: '导入备份', exact: true }).click();
  await (await chooser).setFiles({ name: 'backup.cs', mimeType: 'application/octet-stream', buffer: Buffer.from('fixture') });
  await page.getByText(/已导入.*0/).first().waitFor();
  await page.screenshot({ path: path.join(output, 'hosted-http-account-imported.png'), fullPage: true, animations: 'disabled' });
  await page.getByRole('button', { name: '文件', exact: true }).click();
  const download = page.waitForEvent('download');
  await page.getByRole('menuitem', { name: '导出备份', exact: true }).click();
  assert.equal(await (await download).failure(), null);
  await page.screenshot({ path: path.join(output, 'hosted-http-account-download.png'), fullPage: true, animations: 'disabled' });
  const discover = page.getByRole('button', { name: '发现', exact: true });
  await discover.click();
  await page.getByRole('button', { name: '日志诊断', exact: true }).click();
  const logs = page.waitForEvent('download');
  await page.getByRole('button', { name: '导出日志', exact: true }).click();
  assert.equal(await (await logs).failure(), null);
  await page.screenshot({ path: path.join(output, 'hosted-http-diagnostic-download.png'), fullPage: true, animations: 'disabled' });
  await discover.click();
  await page.getByRole('button', { name: '会话管理', exact: true }).click();
  await page.getByRole('button', { name: '导入/导出', exact: true }).click();
  const threadChooser = page.waitForEvent('filechooser');
  await page.getByRole('menuitem', { name: /导入/ }).click();
  await (await threadChooser).setFiles({ name: 'sessions.zip', mimeType: 'application/zip', buffer: Buffer.from('fixture') });
  await page.getByRole('dialog').waitFor();
  await page.getByText('LAN HTTP file transfer', { exact: true }).waitFor();
  await page.waitForTimeout(350); // Let Ant Design's modal entrance finish before visual evidence.
  await page.screenshot({ path: path.join(output, 'hosted-http-thread-import-preview.png'), fullPage: true, animations: 'disabled' });
  await page.getByRole('dialog').getByRole('button', { name: /关\s*闭/ }).click();
  await page.getByRole('button', { name: '导航', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Codex 主题', exact: true }).click();
  const imageChooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: /使用自己的图片/ }).click();
  await (await imageChooser).setFiles({ name: '局域网主题.png', mimeType: 'image/png', buffer: Buffer.from('fixture') });
  await page.getByRole('dialog').waitFor();
  await page.waitForTimeout(350);
  await page.screenshot({ path: path.join(output, 'hosted-http-dream-skin-image.png'), fullPage: true, animations: 'disabled' });
  await page.setViewportSize({ width: 900, height: 800 });
  await page.screenshot({ path: path.join(output, 'hosted-http-dream-skin-image-narrow.png'), fullPage: true, animations: 'disabled' });
  await page.screenshot({ path: path.join(output, 'hosted-http-initial.png'), fullPage: true, animations: 'disabled' });
  await writeFile(path.join(output, 'inspection.json'), JSON.stringify({
    text: await page.locator('body').innerText(), requests: [...new Set(requests)], fileRequests, errors,
    buttons: await page.getByRole('button').allTextContents(), push: events.stats,
  }, null, 2));
  console.log(JSON.stringify({ origin: page.url(), secureContext: await page.evaluate(() => isSecureContext),
    actions: fileRequests, errors, screenshotDirectory: output }, null, 2));
  assert.deepEqual(errors, []);
  assert.ok(events.stats.gui > 0);
  assert.equal(events.stats.rejected, 0);
  assert.ok(!requests.some(command => ['codex_gui_events', 'hosted_backend_events'].includes(command)));
  await context.close();
} catch (error) {
  if (page) {
    await page.screenshot({ path: path.join(output, 'failure.png'), fullPage: true, animations: 'disabled' });
    await writeFile(path.join(output, 'failure.json'), JSON.stringify({ error: String(error), errors, fileRequests,
      text: await page.locator('body').innerText(), requests: [...new Set(requests)] }, null, 2));
  }
  throw error;
} finally {
  await browser?.close(); stop(); server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}
