import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { build } from 'esbuild';
import { chromium } from '@playwright/test';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const output = path.join(root, '.codex-tmp/lan-http');
const desktop = path.join(root, 'apps/desktop/dist');
const web = path.join(root, 'apps/web/dist');
const marker = '<meta name="codex-switch-runtime" content="hosted">';
const uuid = /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/;
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.wasm': 'application/wasm' };

await mkdir(output, { recursive: true });
await Promise.all([readFile(path.join(desktop, 'index.html')), readFile(path.join(web, 'index.html'))]);
const bundle = await build({ entryPoints: [path.join(root, 'apps/desktop/e2e/lan-http-crypto.ts')],
  bundle: true, write: false, format: 'esm', platform: 'browser' });

async function serve(request, response) {
  const url = new URL(request.url, 'http://localhost');
  if (url.pathname === '/crypto-check.js') {
    response.setHeader('Content-Type', 'text/javascript');
    response.end(bundle.outputFiles[0].contents); return;
  }
  if (url.pathname === '/__codex_switch__/api/invoke') {
    response.writeHead(401, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ ok: false, error: 'Unauthorized' })); return;
  }
  const isWeb = url.pathname.startsWith('/web/');
  const directory = isWeb ? web : desktop;
  const relative = decodeURIComponent(url.pathname.slice(isWeb ? 5 : 1)) || 'index.html';
  const filename = path.resolve(directory, relative);
  if (!filename.startsWith(directory + path.sep)) { response.writeHead(403); response.end(); return; }
  try {
    let bytes = await readFile(filename);
    if (!isWeb && relative === 'index.html' && url.searchParams.has('hosted')) {
      bytes = Buffer.from(bytes.toString().replace('<head>', '<head>' + marker));
    }
    response.setHeader('Content-Type', mime[path.extname(filename)] ?? 'application/octet-stream');
    response.end(bytes);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    response.writeHead(404); response.end();
  }
}

const server = createServer((request, response) => {
  void serve(request, response).catch(error => { console.error(error); response.writeHead(500); response.end(); });
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
let browser;
const results = [];

async function verifyPage(origin, route, label, secure) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 960 }, locale: 'zh-CN' });
  try {
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(origin + route, { waitUntil: 'load' });
    await page.waitForFunction(() => !!document.querySelector('#root')?.childElementCount);
    if (route.includes('hosted')) await page.locator('.hosted-web-api-key-modal').waitFor();
    if (route === '/web/') await page.locator('.login-page').waitFor();
    const capabilities = await page.evaluate(() => ({ secure: isSecureContext,
      uuid: typeof crypto.randomUUID, random: typeof crypto.getRandomValues, subtle: typeof crypto.subtle }));
    assert.equal(capabilities.secure, secure);
    assert.equal(capabilities.uuid, secure ? 'function' : 'undefined');
    assert.equal(capabilities.random, 'function');
    assert.equal(capabilities.subtle, secure ? 'object' : 'undefined');
    const check = await page.evaluate(async () => (await import('/crypto-check.js')).checkCrypto());
    assert.equal(new Set(check.ids).size, check.ids.length);
    for (const id of [...check.ids, check.mappingId]) assert.match(id, uuid);
    assert.equal(check.desktopCode, '94287082');
    assert.equal(check.webCode, '94287082');
    await page.screenshot({ path: path.join(output, label + '.png'), fullPage: true });
    assert.deepEqual(errors, []);
    results.push({ label, origin, capabilities, errors });
    console.log(`PASS ${label}: application rendered, UUIDs, TOTP and saved mappings verified`);
  } finally { await context.close(); }
}

try {
  // A non-loopback origin remains insecure: no browser security overrides or crypto shims.
  browser = await chromium.launch(testBrowserLaunchOptions({
    args: ['--host-resolver-rules=MAP remoteai-http.test 127.0.0.1'],
  }));
  for (const secure of [true, false]) {
    const origin = `http://${secure ? '127.0.0.1' : 'remoteai-http.test'}:${port}`;
    const mode = secure ? 'loopback' : 'lan-http';
    await verifyPage(origin, '/', `desktop-preview-${mode}`, secure);
    await verifyPage(origin, '/?hosted', `desktop-hosted-${mode}`, secure);
    await verifyPage(origin, '/web/', `web-login-${mode}`, secure);
  }
  await writeFile(path.join(output, 'results.json'), JSON.stringify(results, null, 2) + '\n');
} finally {
  await browser?.close();
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}
