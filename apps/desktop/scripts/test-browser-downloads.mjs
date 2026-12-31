import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import http from 'node:http';
import os from 'node:os';
import { chromium, expect as baseExpect } from '@playwright/test';
import { testBrowserArguments } from '../../../scripts/test-browser.mjs';
import { downloadPath, requests, serveFile, size, verifyBackend } from './testing/browserDownloadServer.mjs';

const executable = process.argv[2];
if (!executable) throw new Error('Pass the compiled native test executable; start Vite on 1552.');
// The PDF fixture reuses the TypeScript sample via Node 22's type stripping support.
const pdf = process.argv.includes('--pdf') ? await import('./testing/browserPdf.mjs') : undefined;
const output = new URL('../../../.codex-tmp/browser-downloads/', import.meta.url);
await mkdir(output, { recursive: true });
const address = Object.values(os.networkInterfaces()).flat().find(item => item.family === 'IPv4' && !item.internal)?.address;
if (!address) throw new Error('A LAN address is required to verify insecure blob downloads.');
const server = http.createServer((request, response) => {
  if (pdf?.serve(request, response)) return;
  if ([downloadPath, '/protected', '/once', '/submit', '/opening'].includes(request.url)) {
    return serveFile(request, response);
  }
  response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8',
    'Set-Cookie': 'fixture=1; Path=/protected; HttpOnly; SameSite=Lax' });
  response.end(`<!doctype html><html><body><h1>Browser download fixture</h1>
    <button id="blob" onclick="downloadBlob()">Blob APK</button><a href="${downloadPath}">HTTP file</a>
    <a href="/protected">Session file</a><a href="/once">Single-use file</a>
    <form method="POST" action="/submit"><button>POST file</button></form>
    <a href="/opening">Slow headers</a>
    <a href="data:text/plain,ordinary-download" download="ordinary.txt">Ordinary file</a>
    <script>function downloadBlob(){const a=document.createElement('a');
      a.href=URL.createObjectURL(new Blob([new Uint8Array(262144).fill(42)]));a.download='zcMobile.apk';a.click();}</script>
    </body></html>`);
});
await new Promise(resolve => server.listen(0, address, resolve));
const origin = `http://${address}:${server.address().port}`;
const native = spawn(executable, ['provider_browser::downloads::smoke::browser_download_fixture', '--ignored', '--nocapture'],
  { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: testBrowserArguments().join(' ') } });
let log = ''; native.stdout.on('data', chunk => { log += chunk; }); native.stderr.on('data', chunk => { log += chunk; });
const expect = baseExpect.configure({ timeout: 25_000 });
async function verifyCopy(page, card, scenario, { state, expected = origin + downloadPath }) {
  await card.getByRole('button', { name: /^文件操作/ }).click();
  const copy = page.getByRole('menuitem', { name: '复制链接' });
  await expect(copy).toBeVisible();
  await expect(page.locator('.dw-task-menu:visible')).toHaveCSS('opacity', '1');
  await page.screenshot({ path: fileURLToPath(new URL(`windows-${scenario}-link-${state}.png`, output)),
    animations: 'disabled', caret: 'initial' });
  await copy.click();
  await expect(copy).toBeHidden();
  await expect(page.getByText('已复制链接', { exact: true }).last()).toBeVisible();
  if (state === 'completed') await page.screenshot({
    path: fileURLToPath(new URL(`windows-${scenario}-copied.png`, output)), animations: 'disabled', caret: 'initial' });
  // Compare inside the child process, without logging or returning any clipboard contents.
  await promisify(execFile)('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    'if ((Get-Clipboard -Raw) -cne $env:EXPECTED_DOWNLOAD_URL) { exit 1 }'],
  { windowsHide: true, env: { ...process.env, EXPECTED_DOWNLOAD_URL: expected } });
}

async function verifyNoLink(page, card) {
  await card.getByRole('button', { name: /^文件操作/ }).click();
  await expect(page.getByRole('menuitem', { name: '删除' })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: '复制链接' })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menuitem', { name: '删除' })).toBeHidden();
}

async function verifyFallback(page, child, post) {
  requests.length = 0;
  await page.getByRole('button', { name: '浏览器', exact: true }).click();
  if (post) await child.getByRole('button', { name: 'POST file' }).click();
  else await child.getByRole('link', { name: 'Single-use file' }).click();
  await page.getByRole('button', { name: '下载管理', exact: true }).click();
  const name = post ? 'submit.txt' : 'once.txt';
  const task = page.getByRole('article', { name, exact: true });
  await expect(task).toContainText('已阻止不安全的下载');
  expect(requests.map(r => r.backend)).toEqual([false]);
  await task.getByRole('button', { name: '保留', exact: true }).click();
  await expect(task).toContainText('已完成');
  expect(requests.map(r => [r.backend, r.method])).toEqual(post
    ? [[false, 'POST']] : [[false, 'GET'], [true, 'GET']]);
  const items = await page.evaluate(() => window.__TAURI_INTERNALS__.invoke('browser_downloads'));
  const file = items.find(item => item.name === name);
  expect(file).toMatchObject({ status: 'completed', received: 262144, size: 262144 });
  const record = path.join(process.env.APPDATA, 'dev.codex.switch.browser-downloads',
    'browser-download-records', `${file.id}.json`);
  await expect.poll(async () => {
    const destination = await readFile(record, 'utf8').catch(() => null);
    return destination && (await readFile(JSON.parse(destination))).equals(Buffer.alloc(262144, 7));
  }).toBe(true);
}

async function verifyPendingRemoval(page, child) {
  requests.length = 0;
  await page.getByRole('button', { name: '浏览器', exact: true }).click();
  await child.getByRole('link', { name: 'Slow headers' }).click();
  await page.getByRole('button', { name: '下载管理', exact: true }).click();
  const task = page.getByRole('article', { name: 'opening.bin', exact: true });
  await task.getByRole('button', { name: '保留', exact: true }).click();
  await expect.poll(() => requests.map(r => r.backend)).toEqual([false, true]);
  await task.getByRole('button', { name: '暂停', exact: true }).click();
  await expect(task).toContainText('已暂停');
  await expect.poll(() => requests[1].closed).toBe(true);
  await task.getByRole('button', { name: '继续下载', exact: true }).click();
  await expect.poll(() => requests.length).toBe(3);
  await task.getByRole('button', { name: /^文件操作/ }).click();
  await page.getByRole('menuitem', { name: '删除' }).click();
  await expect(task).toHaveCount(0);
  await expect.poll(() => requests.every(request => request.closed)).toBe(true);
}

async function verifyDismissedTab(page, child, scenario) {
  const downloads = page.getByRole('button', { name: '下载管理', exact: true });
  const browser = page.getByRole('button', { name: '浏览器', exact: true });
  const task = page.getByRole('article', { name: 'sample.bin', exact: true });
  // Exercise both completion and removal for each engine after closing its tab.
  const session = scenario === 'remote' || scenario === 'local-dark-20px';
  requests.length = 0;
  await browser.click();
  await child.getByRole('link', { name: session ? 'Session file' : 'HTTP file' }).click();
  await downloads.click();
  await task.getByRole('button', { name: '保留', exact: true }).click();
  await expect.poll(async () => Number(await task.getByRole('progressbar').getAttribute('value'))).toBeGreaterThan(0);
  await browser.click();
  await page.locator('.pm-browser-tab.active').getByRole('button', { name: /^关闭 / }).click();
  await downloads.click();
  if (session) {
    await expect.poll(() => child.isClosed() || child.url()).toBe('about:blank');
    expect(requests.map(r => [r.backend, r.cookie])).toEqual([[false, true]]);
    // A window reference held by the opener must not bring back a page hidden for downloads.
    await expect(child.goto(origin + '/late-navigation')).rejects.toThrow(/ERR_ABORTED/);
    expect(child.url()).toBe('about:blank');
  } else {
    await expect.poll(() => child.isClosed()).toBe(true);
    expect(requests.filter(r => r.backend)).toHaveLength(1);
  }
  await task.getByRole('button', { name: '暂停', exact: true }).click();
  await expect(task).toContainText('已暂停');
  const capture = state => page.screenshot({ caret: 'initial', animations: 'disabled',
    path: fileURLToPath(new URL(`windows-${scenario}-dismissed-${state}.png`, output)) });
  await capture('paused');
  await task.getByRole('button', { name: '继续下载', exact: true }).click();
  await expect(task).toContainText('下载中');
  if (!scenario.includes('dark')) {
    await expect(task).toContainText('已完成');
    if (!session) verifyBackend(expect);
    const items = await page.evaluate(() => window.__TAURI_INTERNALS__.invoke('browser_downloads'));
    const file = items.find(item => item.name === 'sample.bin');
    expect(file).toMatchObject({ status: 'completed', received: size, size });
    const record = path.join(process.env.APPDATA, 'dev.codex.switch.browser-downloads',
      'browser-download-records', `${file.id}.json`);
    await expect.poll(async () => {
      const destination = await readFile(record, 'utf8').catch(() => null);
      return destination && (await readFile(JSON.parse(destination))).equals(Buffer.alloc(size, 7));
    }).toBe(true);
    await capture('finished');
  }
  await task.getByRole('button', { name: '文件操作：sample.bin' }).click();
  await page.getByRole('menuitem', { name: '删除' }).click();
  await expect(task).toHaveCount(0);
  await expect.poll(() => child.isClosed()).toBe(true);
  await capture('deleted');
  const items = await page.evaluate(() => window.__TAURI_INTERNALS__.invoke('browser_downloads'));
  expect(items.some(item => item.name === 'sample.bin')).toBe(false);
}
let browser, children;
try {
  await expect.poll(async () => {
    try { return (await fetch('http://127.0.0.1:9371/json/version')).ok; } catch { return false; }
  }, { timeout: 60_000 }).toBe(true);
  browser = await chromium.connectOverCDP('http://127.0.0.1:9371', { noDefaults: true });
  await expect.poll(() => browser.contexts()[0].pages()
    .some(page => page.url().includes('browser-downloads-harness'))).toBe(true);
  const page = browser.contexts()[0].pages().find(page => page.url().includes('browser-downloads-harness'));
  page.on('console', message => { if (message.type() === 'error') log += `\nconsole: ${message.text()}`; });
  page.on('pageerror', error => { log += `\npageerror: ${error.message}`; });
  const scenarios = ['local', 'remote', 'local-dark-20px', 'remote-dark-20px'];
  for (const scenario of scenarios) {
    const mode = scenario.startsWith('local') ? 'local' : 'remote';
    const enlarged = scenario.includes('dark');
    if (scenario !== 'local') {
      await children?.close(); children = undefined;
      await page.goto(`http://127.0.0.1:1552/e2e/browser-downloads-harness.html?mode=${mode}${enlarged ? '&dark&font=20' : ''}`);
    }
    await page.evaluate(enlarged => window.__TAURI_INTERNALS__.invoke('fixture_size',
      { width: enlarged ? 980 : 1200, height: 800 }), enlarged);
    await page.getByLabel('页面地址', { exact: true }).waitFor();
    await page.evaluate(() => window.clearBrowserDownloadFixture());
    await page.getByLabel('页面地址', { exact: true }).fill(origin);
    await page.getByLabel('页面地址', { exact: true }).press('Enter');
    if (!children) {
      await expect.poll(async () => {
        try { return (await fetch('http://127.0.0.1:9372/json/version')).ok; } catch { return false; }
      }).toBe(true);
      // Keep WebView2's real download delegate; Playwright's default download override bypasses it.
      children = await chromium.connectOverCDP('http://127.0.0.1:9372', { noDefaults: true });
    }
    await expect.poll(() => children.contexts().flatMap(context => context.pages())
      .some(child => child.url().startsWith(origin))).toBe(true);
    const child = children.contexts().flatMap(context => context.pages()).filter(child => child.url().startsWith(origin)).at(-1);
    child.on('console', message => { log += `\nchild: ${message.type()}: ${message.text()}`; });
    if (pdf) {
      await pdf.verify({ page, child, scenario, expect, verifyCopy, verifyNoLink });
      continue;
    }
    await child.getByRole('button', { name: 'Blob APK' }).click();
    await expect.poll(async () => (await page.evaluate(() => window.__TAURI_INTERNALS__.invoke('browser_downloads')))
      .filter(task => task.awaitingConfirmation).length).toBe(1);
    await page.getByRole('button', { name: '下载管理', exact: true }).click();
    const card = page.getByRole('article', { name: 'zcMobile.apk', exact: true }).last();
    await expect(card).toContainText('已阻止不安全的下载');
    await page.screenshot({ path: fileURLToPath(new URL(`windows-${scenario}-blocked.png`, output)) });
    await card.getByRole('button', { name: '保留', exact: true }).click();
    await expect(card).toContainText('已完成');
    await page.screenshot({ path: fileURLToPath(new URL(`windows-${scenario}-completed.png`, output)) });
    const completed = await page.evaluate(() => window.__TAURI_INTERNALS__.invoke('browser_downloads'));
    const blobTask = completed.find(task => task.name === 'zcMobile.apk');
    const record = path.join(process.env.APPDATA, 'dev.codex.switch.browser-downloads', 'browser-download-records', `${blobTask.id}.json`);
    const savedPath = JSON.parse(await readFile(record, 'utf8'));
    expect(await readFile(savedPath)).toEqual(Buffer.alloc(262144, 42));
    await verifyNoLink(page, card);
    requests.length = 0;
    await page.getByRole('button', { name: '浏览器', exact: true }).click();
    await child.getByRole('link', { name: 'HTTP file' }).click();
    await page.getByRole('button', { name: '下载管理', exact: true }).click();
    const slow = page.getByRole('article', { name: 'sample.bin', exact: true }).last();
    await expect(slow).toContainText('已阻止不安全的下载');
    await verifyCopy(page, slow, scenario, { state: 'pending' });
    await expect(slow).toContainText('已阻止不安全的下载');
    expect(requests.length).toBeGreaterThan(0);
    expect(requests.some(r => r.backend)).toBe(false);
    await slow.getByRole('button', { name: '保留', exact: true }).click();
    await expect(slow.getByRole('progressbar')).not.toHaveAttribute('value', '0');
    await slow.getByRole('button', { name: '暂停', exact: true }).click();
    await expect(slow).toContainText('已暂停');
    await page.screenshot({ path: fileURLToPath(new URL(`windows-${scenario}-paused.png`, output)) });
    await verifyCopy(page, slow, scenario, { state: 'paused' });
    await expect(slow).toContainText('已暂停');
    await slow.getByRole('button', { name: '继续下载', exact: true }).click();
    await expect(slow).toContainText('下载中');
    await page.screenshot({ path: fileURLToPath(new URL(`windows-${scenario}-progress.png`, output)) });
    await expect(slow).toContainText('已完成');
    verifyBackend(expect);
    await verifyCopy(page, slow, scenario, { state: 'completed' });
    const snapshots = await page.evaluate(() => window.__TAURI_INTERNALS__.invoke('browser_downloads'));
    expect(JSON.stringify(snapshots)).not.toContain('part=');
    const httpTask = snapshots.find(task => task.name === 'sample.bin');
    const linkFile = path.join(path.dirname(record), `${httpTask.id}.link`);
    const sealed = await readFile(linkFile);
    expect(sealed.length).toBeGreaterThan(0);
    expect(sealed.includes('part=')).toBe(false);
    await page.getByRole('button', { name: '浏览器', exact: true }).click();
    await child.getByRole('link', { name: 'Ordinary file' }).click();
    await page.getByRole('button', { name: '下载管理', exact: true }).click();
    await expect(page.getByRole('article', { name: 'ordinary.txt', exact: true })).toContainText('已完成');
    await verifyNoLink(page, page.getByRole('article', { name: 'ordinary.txt', exact: true }));
    await slow.getByRole('button', { name: '文件操作：sample.bin' }).click();
    await page.getByRole('menuitem', { name: '删除' }).click();
    await expect(slow).toHaveCount(0);
    await expect(readFile(linkFile)).rejects.toHaveProperty('code', 'ENOENT');
    await page.getByRole('button', { name: '浏览器', exact: true }).click();
    await child.getByRole('button', { name: 'Blob APK' }).click();
    await page.getByRole('button', { name: '下载管理', exact: true }).click();
    const pending = page.locator('.dw-active-card').filter({ hasText: 'zcMobile.apk' });
    await expect(pending).toContainText('已阻止不安全的下载');
    await pending.getByRole('button', { name: '文件操作：zcMobile.apk' }).click();
    await page.getByRole('menuitem', { name: '删除' }).click();
    await expect(pending).toHaveCount(0);
    const remaining = await page.evaluate(() => window.__TAURI_INTERNALS__.invoke('browser_downloads'));
    expect(remaining.some(task => task.awaitingConfirmation)).toBe(false);
    await verifyFallback(page, child, enlarged);
    if (!enlarged) await verifyPendingRemoval(page, child);
    await verifyDismissedTab(page, child, scenario);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
  console.log(`Native ${pdf ? 'PDF previews' : 'HTTP/blob downloads'} passed in local and remote modes.`);
} finally {
  await writeFile(new URL('native.log', output), log);
  await browser?.close(); await children?.close(); native.kill();
  server.closeAllConnections(); server.close();
}
