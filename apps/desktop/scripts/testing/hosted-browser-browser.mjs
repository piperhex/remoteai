import { createServer } from 'vite';
import { createServer as createHttpServer } from 'node:http';
import { chromium } from '@playwright/test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { testBrowserLaunchOptions } from '../../../../scripts/test-browser.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const report = path.resolve(root, '../../.codex-tmp/lan-parity/remote-browser-evidence');
await mkdir(report, { recursive: true });
const rust = await readFile(path.join(root, 'src-tauri/src/browser_home/server.rs'), 'utf8');
const fragments = rust.match(/const HOSTED_HOME_POLICY: &str = concat!\(([\s\S]*?)\);/)[1];
const homePolicy = [...fragments.matchAll(/"(?:[^"\\]|\\.)*"/g)].map(([text]) => JSON.parse(text)).join('');
const parentPolicy = "default-src 'self'; connect-src 'self'; script-src 'self' 'unsafe-inline'; "
  + "style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; media-src 'self' blob:; "
  + "frame-src 'self'; object-src 'none'; base-uri 'self'";
const sinkRequests = [], opened = [], requests = [], errors = [];
const sink = createHttpServer((request, response) => { sinkRequests.push(request.url); response.end('outside'); });
await new Promise(resolve => sink.listen(0, '127.0.0.1', resolve));
const outside = `http://127.0.0.1:${sink.address().port}`;
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLttAAAAABJRU5ErkJggg==';
let rejectOpen = false, forbiddenApiCalls = 0;
const homeScript = `
  const result = { module: true, parentDenied: false, storageDenied: false, connectDenied: false };
  try { parent.document.body; } catch { result.parentDenied = true; }
  try { sessionStorage.getItem('codex-switch:hosted-web-api-key'); } catch { result.storageDenied = true; }
  await Promise.all([fetch('/__codex_switch__/forbidden').catch(() => { result.connectDenied = true; }),
    fetch('${outside}/fetch').catch(() => {})]);
  try { const socket = new WebSocket('${outside.replace('http:', 'ws:')}/socket'); socket.onerror = () => {}; } catch {}
  parent.postMessage({ type: 'fixture:home', result }, '*');
`;
const fixturePlugin = { name: 'hosted-browser-fixture', configureServer(server) {
  server.middlewares.use(async (request, response, next) => {
    response.setHeader('Content-Security-Policy', parentPolicy);
    if (request.url === '/__codex_switch__/api/invoke') {
      let body = ''; for await (const bytes of request) body += bytes;
      const { command, args } = JSON.parse(body);
      assert.equal(request.headers['x-api-key'], 'fixture-key');
      if (command === 'hosted_open_url') opened.push(args.url);
      response.setHeader('Content-Type', 'application/json');
      response.end(JSON.stringify(command === 'hosted_open_url' && rejectOpen
        ? { ok: false, error: 'fixture failure' }
        : { ok: true, result: command === 'hosted_image_load' ? `data:image/png;base64,${png}` : {} }));
      return;
    }
    if (request.url === '/__codex_switch__/forbidden') { forbiddenApiCalls++; response.end('denied'); return; }
    if (!request.url?.startsWith('/browser-home/site/fixture/')) { next(); return; }
    response.setHeader('Content-Security-Policy', homePolicy);
    response.setHeader('Access-Control-Allow-Origin', '*');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    if (request.url.endsWith('/home.js')) {
      response.setHeader('Content-Type', 'text/javascript'); response.end(homeScript); return;
    }
    response.setHeader('Content-Type', 'text/html');
    response.end(`<!doctype html><html><body><h1>Cached browser home</h1>
      <script type="module" src="./home.js"></script><script src="${outside}/script.js"></script>
      <img src="${outside}/image.png"><iframe src="${outside}/frame"></iframe>
      <form action="${outside}/form"><button>submit</button></form>
      <a id="escape" href="${outside}/navigation">escape</a>
      <style>body { font: 14px sans-serif; }</style></body></html>`);
  });
} };
const origin = 'http://remoteai-http.test:1498';
const entry = `${origin}/scripts/testing/fixtures/hosted-browser.html`;
const server = await createServer({ root, configFile: path.join(root, 'scripts/vite.config.ts'), plugins: [fixturePlugin],
  server: { port: 1498, host: '127.0.0.1', strictPort: true, allowedHosts: ['remoteai-http.test'], watch: null, hmr: false } });
await server.listen();
const browser = await chromium.launch(testBrowserLaunchOptions({ headless: true,
  args: ['--host-resolver-rules=MAP remoteai-http.test 127.0.0.1', '--no-proxy-server'] }));
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
page.on('pageerror', error => errors.push(error.stack || String(error)));
page.on('request', request => requests.push(request.url()));
await page.addInitScript(() => {
  window.homeEvidence = null;
  addEventListener('message', event => {
    if (event.data?.type === 'fixture:home') window.homeEvidence = { ...event.data.result, origin: event.origin };
  });
});
try {
  await page.goto(entry);
  const button = page.locator('.pm-browser-feedback button');
  await button.waitFor();
  await page.waitForTimeout(300);
  assert.deepEqual(errors, []);
  assert.equal(await page.evaluate(() => isSecureContext), false);
  assert.equal(await page.locator('iframe').count(), 0);
  assert.equal(opened.length, 0);
  await page.screenshot({ path: path.join(report, 'hosted-browser-light-14px.png'), fullPage: true });
  await button.click(); await page.waitForFunction(() => !document.querySelector('.ant-btn-loading'));
  assert.deepEqual(opened, ['https://example.test/documentation']);
  await page.locator('.pm-browser-toolbar button[title="Open in the client browser"]').click();
  await page.waitForTimeout(150);
  assert.equal(opened.length, 2);
  const link = page.getByRole('link', { name: 'example.test/documentation' });
  assert.equal(await link.getAttribute('href'), null);
  await link.click({ modifiers: ['Control'] }); await link.click({ button: 'middle' });
  await link.focus(); await page.keyboard.press('Enter');
  await page.waitForTimeout(150); assert.equal(opened.length, 5);
  rejectOpen = true; await button.click(); await page.locator('.pm-browser-feedback [role="alert"]').waitFor();
  await page.screenshot({ path: path.join(report, 'hosted-browser-open-error.png'), fullPage: true });
  rejectOpen = false;
  await page.setViewportSize({ width: 900, height: 900 });
  await page.goto(`${entry}?lang=zh&font=20&theme=dark`);
  await page.locator('.pm-browser-feedback button').waitFor();
  await page.screenshot({ path: path.join(report, 'hosted-browser-zh-dark-20px.png'), fullPage: true });
  await page.goto(`${entry}?headers=1&lang=zh&font=20&theme=dark`);
  await page.locator('.pm-browser-feedback').waitFor();
  assert.equal(await page.locator('.pm-browser-feedback button, iframe').count(), 0);
  assert.equal(await page.getByRole('button', { name: '在客户端浏览器中打开', exact: true }).isDisabled(), true);
  await page.screenshot({ path: path.join(report, 'hosted-browser-headers-zh-dark-20px.png'), fullPage: true });
  const ordinaryOutside = requests.filter(url => /^https?:/.test(url) && !url.startsWith(`${origin}/`));
  assert.deepEqual(ordinaryOutside, []); assert.deepEqual(errors, []);
  await page.goto(`${entry}?home=1`);
  await page.waitForFunction(() => window.homeEvidence !== null);
  const home = await page.evaluate(() => window.homeEvidence);
  assert.deepEqual(home, { module: true, parentDenied: true, storageDenied: true, connectDenied: true, origin: 'null' });
  assert.equal(forbiddenApiCalls, 0);
  const frame = page.frameLocator('.browser-custom-home');
  await frame.getByRole('button', { name: 'submit' }).click();
  await frame.locator('#escape').click();
  await page.waitForTimeout(150);
  assert.deepEqual(sinkRequests, []);
  await writeFile(path.join(report, 'verification.json'), JSON.stringify({
    secure: false, ordinaryOutside, errors, opened, home, forbiddenApiCalls, sinkRequests, homePolicy,
  }, null, 2));
  console.log(JSON.stringify({ report, ordinaryOutside, opened: opened.length, home, sinkRequests }));
} catch (error) {
  console.error(JSON.stringify({ errors, opened, page: await page.locator('body').innerText() }));
  throw error;
} finally {
  await browser.close(); await server.close(); await new Promise(resolve => sink.close(resolve));
}
