import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { chromium, expect as baseExpect } from '@playwright/test';
import { testBrowserArguments, testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';

// Run the website-tabs Vite fixture on 1552 and pass the Windows codex_switch_lib_tests executable.
const executable = process.argv[2];
if (!executable) throw new Error('Pass the native browser test executable.');
const expect = baseExpect.configure({ timeout: 20_000 });
const origin = 'http://127.0.0.1:18336';
const harness = 'http://127.0.0.1:1552';
const output = new URL('../../../.codex-tmp/managed-browser-recovery/', import.meta.url);
await mkdir(output, { recursive: true });
const visits = new Map();
let resumeCapture;
const server = http.createServer((request, response) => {
  const path = request.url;
  if (path === '/continue-capture') { resumeCapture?.(); response.end(); return; }
  const visit = (visits.get(path) ?? 0) + 1;
  visits.set(path, visit);
  response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(`<!doctype html><title>项目概览</title><body style="font:16px system-ui;padding:32px">
    <h1>项目概览</h1><p>页面已加载 · ${visit}</p></body>`);
});
await new Promise((resolve, reject) => { server.once('error', reject); server.listen(18336, '127.0.0.1', resolve); });
const debugPort = '9367';
const native = spawn(executable, ['provider_browser::automation::tests::opens_conversation_browser',
  '--ignored', '--nocapture'], { windowsHide: true, stdio: 'inherit', env: { ...process.env,
  BROWSER_TEST_DEBUG_PORT: debugPort, BROWSER_TEST_IDENTIFIER: `dev.codex.switch.recovery-${Date.now()}`,
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: testBrowserArguments().join(' ') } });
let host, viewers;
try {
  const cdp = `http://127.0.0.1:${debugPort}`;
  await expect.poll(async () => fetch(`${cdp}/json/version`).then(r => r.ok).catch(() => false),
    { timeout: 60_000 }).toBe(true);
  host = await chromium.connectOverCDP(cdp);
  const context = host.contexts()[0];
  let main;
  await expect.poll(() => Boolean(main = context.pages().find(p => p.url().includes('website-tabs-harness')))).toBe(true);
  const request = input => main.evaluate(request => window.__TAURI_INTERNALS__.invoke('codex_gui_browser', { request }), input);
  await seedHistory(main);
  await main.goto(`${harness}/e2e/browser-page-menu-harness.html?mode=local`);
  await main.getByRole('button', { name: '打开网页' }).click();
  await verify(main, request, { mode: 'windows-local', threadId: 'page-menu-local' });
  viewers = await chromium.launch(testBrowserLaunchOptions());
  for (const mode of ['remote', 'web']) {
    const threadId = 'preview-thread';
    await request({ threadId, command: { action: 'open', requestId: mode, destination: 'agentHub', url: origin + '/' } });
    const page = await viewers.newPage({ viewport: { width: mode === 'remote' ? 1440 : 1024, height: 900 } });
    await seedHistory(page);
    const controls = [];
    await page.route('http://127.0.0.1:1554/request', async route => {
      const headers = { 'Access-Control-Allow-Origin': harness, 'Access-Control-Allow-Headers': 'Content-Type' };
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
      const input = route.request().postDataJSON();
      if (!['screenshot', 'list', 'extensions'].includes(input.command.action)) controls.push(input.command);
      try { await route.fulfill({ headers, json: await request(input) }); }
      catch (error) {
        const code = String(error).match(/market\.\w+/)?.[0];
        await route.fulfill({ headers, status: 400, json: { error: code ?? String(error) } });
      }
    });
    await page.goto(`${harness}/e2e/website-tabs-harness.html?mode=${mode}&automation=1${mode === 'web' ? '&dark=1' : ''}`);
    await expect(page.locator('.website-browser-stream')).toBeVisible();
    try { await verify(page, request, { mode, threadId }); }
    catch (error) {
      console.error(mode, controls, await request({ threadId, command: { action: 'list' } }), [...visits]);
      throw error;
    }
    await page.close();
  }
} finally {
  await viewers?.close(); await host?.close(); native.kill(); server.closeAllConnections(); server.close();
}

function seedHistory(page) {
  return page.addInitScript(origin => {
    const entries = [{ id: 'recent', kind: 'visit', url: origin + '/overview', title: '项目概览', at: 1 }];
    localStorage.setItem('remoteai:browser-data:guest', JSON.stringify({ document: { revision: 0, entries } }));
  }, origin);
}

async function capture(page, mode, state) {
  await page.screenshot({ path: fileURLToPath(new URL(`${mode}-${state}.png`, output)), animations: 'disabled' });
  if (mode !== 'windows-local' || !process.env.BROWSER_RECOVERY_CAPTURE) return;
  console.log(`Native window ready: ${state}`);
  await new Promise(resolve => {
    const timer = setTimeout(resolve, 60_000);
    resumeCapture = () => { clearTimeout(timer); resolve(); };
  });
  resumeCapture = undefined;
}

async function verify(page, request, { mode, threadId }) {
  const tabs = async () => (await request({ threadId, command: { action: 'list' } })).tabs;
  const close = id => request({ threadId, tabId: id, command: { action: 'close' } });
  const address = page.getByRole('combobox', { name: '页面地址', exact: true });
  const reload = page.getByRole('button', { name: '刷新', exact: true });
  const visit = async url => { await address.fill(url); await address.press('Enter'); };
  const path = '/' + mode;
  await expect(address).toHaveValue(origin + '/');
  await visit(origin + path);
  await expect.poll(() => visits.get(path)).toBe(1);
  await reload.click();
  await expect.poll(() => visits.get(path)).toBe(2);
  const [first] = await tabs();
  await expect.poll(async () => (await tabs())[0]?.url).toBe(origin + path);
  await expect(address).toHaveValue(origin + path);
  await expect(reload).toBeVisible();
  // These fixture clients deliberately miss the close notification while the owner releases the real WebView.
  await close(first.id);
  await reload.click();
  await expect.poll(() => visits.get(path)).toBe(3);
  const [second] = await tabs();
  expect(second.id).not.toBe(first.id);
  await close(second.id);
  await visit(origin + path + '/next');
  await expect.poll(() => visits.get(path + '/next')).toBe(1);
  await expect.poll(async () => (await tabs()).map(t => t.url)).toEqual([origin + path + '/next']);
  await expect(address).toHaveValue(origin + path + '/next');
  if (mode !== 'windows-local') await expect(page.locator('.website-browser-stream')).toBeVisible();
  await capture(page, mode, 'recovered');
  await close((await tabs())[0].id);
  await verifyError(page, mode, address);
  await visit(origin + path + '/done');
  await expect.poll(() => visits.get(path + '/done')).toBe(1);
  await expect(page.locator('.pm-browser-command-error')).toHaveCount(0);
  await close((await tabs())[0].id);
  console.log(`Passed ${mode}: live reload and navigation, recovery after close, localized feedback and retry.`);
}

async function verifyError(page, mode, address) {
  const error = page.locator('.pm-browser-command-error');
  const back = page.getByRole('button', { name: '后退', exact: true });
  await back.click(); await back.click();
  await expect(error).toHaveText('此标签页已关闭，请重新打开页面。');
  await expect(error).toHaveCount(1);
  await address.fill(origin);
  const errorBox = await error.boundingBox(), inputBox = await address.boundingBox();
  expect(errorBox.y + errorBox.height).toBeLessThanOrEqual(inputBox.y);
  let overlayBrowser;
  try {
    let popup = page;
    if (mode === 'windows-local') {
      const cdp = 'http://127.0.0.1:' + debugPort;
      const isOverlay = url => url.startsWith('about:blank#remoteai-browser-overlay');
      await expect.poll(async () => (await fetch(cdp + '/json/list').then(r => r.json()))
        .some(entry => isOverlay(entry.url))).toBe(true);
      overlayBrowser = await chromium.connectOverCDP(cdp);
      popup = overlayBrowser.contexts().flatMap(context => context.pages()).find(entry => isOverlay(entry.url()));
      expect(popup).toBeDefined();
    }
    const list = popup.getByRole('listbox', { name: '历史记录' });
    await expect(list.getByRole('option').first()).toBeVisible();
    expect((await list.boundingBox()).y).toBeGreaterThanOrEqual(inputBox.y + inputBox.height);
    if (overlayBrowser) await list.screenshot({ path: fileURLToPath(new URL('windows-local-suggestions.png', output)) });
    await capture(page, mode, 'error');
  } finally { await overlayBrowser?.close(); }
}
