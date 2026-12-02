import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, expect } from '@playwright/test';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';
import { verifyDelayedCredentialRejection } from './hosted-credential-races.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const assets = path.join(root, 'apps/desktop/dist');
const output = path.join(root, '.codex-tmp/hosted-credentials');
const storageKey = 'codex-switch:hosted-web-api-key';
const marker = '<meta name="codex-switch-runtime" content="hosted">';
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.wasm': 'application/wasm' };
let acceptedKey = 'credential-test-key';
let rejected = 0;
let authorized = 0;

async function serve(request, response) {
  const url = new URL(request.url, 'http://localhost');
  if (url.pathname === '/__codex_switch__/api/invoke') {
    response.setHeader('Content-Type', 'application/json');
    if (request.headers['x-api-key'] !== acceptedKey) {
      rejected++; response.writeHead(401); response.end('{}'); return;
    }
    authorized++;
    let body = '';
    for await (const chunk of request) body += chunk;
    const { command } = JSON.parse(body);
    const result = command === 'get_app_settings'
      ? { tokenUsageWeeks: 10, tokenUsageRefreshSeconds: 60, themeColor: '#16a085' } : [];
    response.end(JSON.stringify({ ok: true, result })); return;
  }
  const filename = path.resolve(assets, '.' + url.pathname + (url.pathname.endsWith('/') ? 'index.html' : ''));
  if (!filename.startsWith(assets + path.sep)) { response.writeHead(403); response.end(); return; }
  try {
    let bytes = await readFile(filename);
    if (path.extname(filename) === '.html') bytes = Buffer.from(bytes.toString().replace('<head>', '<head>' + marker));
    response.setHeader('Content-Type', mime[path.extname(filename)] ?? 'application/octet-stream');
    response.end(bytes);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    response.writeHead(404); response.end();
  }
}

await mkdir(output, { recursive: true });
await readFile(path.join(assets, 'index.html'));
const server = createServer((request, response) => {
  void serve(request, response).catch(error => { console.error(error); response.writeHead(500); response.end(); });
});
const serveOnly = process.argv.includes('--serve');
await new Promise(resolve => server.listen(serveOnly ? 1527 : 0, '127.0.0.1', resolve));
const port = server.address().port;

async function signIn(page, key) {
  const dialog = page.locator('.hosted-web-api-key-modal');
  await expect(dialog).toBeVisible();
  await dialog.locator('input').fill(key);
  await dialog.locator('.ant-modal-footer .ant-btn-primary').click();
  await expect(dialog).toBeHidden();
  await expect.poll(() => page.evaluate(key => localStorage.getItem(key), storageKey)).toBe(key);
}

async function verify(browser, hostname) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 960 }, locale: 'zh-CN' });
  const errors = [];
  context.on('page', page => page.on('pageerror', error => errors.push(error.message)));
  const url = `http://${hostname}:${port}/#token-usage`;
  acceptedKey = 'credential-test-key';
  try {
    let page = await context.newPage();
    await page.goto(url);
    await expect(page.locator('.hosted-web-api-key-modal input')).toBeVisible();
    await page.screenshot({ path: path.join(output, `${hostname}-sign-in.png`), animations: 'disabled' });
    await signIn(page, acceptedKey);
    await expect.poll(() => authorized).toBeGreaterThan(0);
    await page.close();
    const before = { rejected, authorized };
    page = await context.newPage();
    await page.goto(url);
    await expect.poll(() => authorized).toBeGreaterThan(before.authorized);
    await expect(page.locator('.hosted-web-api-key-modal')).toBeHidden();
    assert.equal(rejected, before.rejected);
    assert.equal(await page.evaluate(key => sessionStorage.getItem(key), storageKey), null);
    await expect(page.getByRole('button', { name: '刷新', exact: true })).toBeEnabled();
    await page.screenshot({ path: path.join(output, `${hostname}-reopened.png`), animations: 'disabled' });
    await page.reload();
    await expect(page.locator('.hosted-web-api-key-modal')).toBeHidden();
    assert.equal(rejected, before.rejected);
    acceptedKey = 'rotated-test-key';
    await page.reload();
    await signIn(page, acceptedKey);
    assert.deepEqual(errors, []);
    return { hostname, reopenedWithoutPrompt: true, refreshedWithoutPrompt: true, rotationPrompted: true, errors };
  } finally { await context.close(); }
}

if (serveOnly) {
  console.log(`Credential fixture ready at http://127.0.0.1:${port}/#token-usage`);
} else {
  let browser;
  try {
    browser = await chromium.launch(testBrowserLaunchOptions({
      args: ['--host-resolver-rules=MAP credential-lan.test 127.0.0.1'],
    }));
    const results = [];
    for (const hostname of ['127.0.0.1', 'credential-lan.test']) {
      results.push(await verify(browser, hostname));
      results.push(await verifyDelayedCredentialRejection(browser, {
        url: `http://${hostname}:${port}/#token-usage`, acceptedKey, output, hostname,
      }));
    }
    await writeFile(path.join(output, 'results.json'), JSON.stringify(results, null, 2) + '\n');
    console.log(JSON.stringify(results));
  } finally {
    await browser?.close();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
}
