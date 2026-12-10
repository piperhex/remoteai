// Run with the isolated opens_browser_data WebView2 fixture and its Vite harness on port 1572.
import assert from 'node:assert/strict';
import { connectWebView2Page } from './testing/webview2-page.mjs';
import { mkdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { chromium, expect } from '@playwright/test';

const evidence = fileURLToPath(new URL('../../../.codex-tmp/browser-window-opener/', import.meta.url));
const submissions = [];
const listen = async render => {
  const server = createServer((request, response) => {
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    response.end('<!doctype html><meta charset="utf-8"><style>body{font:18px system-ui;padding:32px}'
      + 'button,a{font:inherit;margin:8px;padding:8px}output{display:block;margin:12px}</style>' + render(request, response));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { origin: 'http://127.0.0.1:' + server.address().port, close: () => server.close() };
};
const callback = await listen((request, response) => {
  if (request.url === '/submit') {
    let body = '';
    request.on('data', chunk => { body += chunk; });
    request.on('end', () => submissions.push([request.method, body]));
  }
  if (request.url === '/isolated') response.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  return '<title>测试授权页</title><h1>测试授权页</h1><button>返回测试结果</button><script>'
    + 'document.querySelector("button").onclick=()=>{window.opener.postMessage("callback-ok",'
    + JSON.stringify(site.origin) + ');window.close()};</script>';
});
const site = await listen(() => `<title>登录回调测试</title><h1>登录回调测试</h1>
  <button id="direct">打开授权页</button><button id="blank">先打开空白页</button>
  <a href="${callback.origin}/isolated" target="_blank" rel="opener">隔离页面</a>
  <a href="${callback.origin}/detached" target="_blank" rel="noopener">独立页面</a>
  <form action="${callback.origin}/submit" target="_blank" method="post">
    <input type="hidden" name="state" value="fixture"><button>提交测试表单</button></form>
  <output>等待回调</output><script>
  direct.onclick=()=>{window.child=window.open('${callback.origin}/authorize','login','popup')};
  blank.onclick=()=>{window.child=window.open('','login'); child.location='${callback.origin}/authorize'};
  onmessage=event=>{if(event.origin==='${callback.origin}' && event.source===window.child && event.data==='callback-ok')
    document.querySelector('output').textContent='已收到授权页回调'};
  </script>`);

const managed = process.argv.includes('--managed');
// --managed uses opens_conversation_browser on ports 9367/9368 with Vite on 1552.
const endpoint = 'http://127.0.0.1:' + (managed ? 9368 : 9356);
async function withChild(url, check) {
  const { connection, page } = await connectWebView2Page(endpoint, url);
  try { await check(page); } finally { await connection.close(); }
}

async function verify(host, mode) {
  await host.goto('http://127.0.0.1:1572/e2e/browser-data-harness.html?mode=' + mode);
  const address = host.getByRole('combobox');
  await address.fill(site.origin);
  await address.press('Enter');
  const tabs = host.getByRole('tab');
  await expect(tabs.first()).toHaveAccessibleName('登录回调测试');
  const engine = await chromium.connectOverCDP(endpoint);
  try {
    const context = engine.contexts()[0];
    const parent = context.pages().find(page => page.url() === site.origin + '/');
    assert.ok(parent);
    for (const id of ['direct', 'blank']) {
      await parent.locator('#' + id).click();
      await expect(tabs).toHaveCount(2);
      await expect(address).toHaveValue(callback.origin + '/authorize');
      await withChild(callback.origin + '/authorize', async child => {
        assert.equal(await child.evaluate(() => window.opener !== null), true, 'Popup must retain its opener');
        assert.equal(await child.evaluate(() => typeof window.__TAURI_INTERNALS__), 'undefined');
        await child.getByRole('button').click();
      });
      await expect(tabs).toHaveCount(1);
      await expect(parent.locator('output')).toHaveText('已收到授权页回调');
      assert.equal(await parent.evaluate(() => window.child.closed), true);
      if (id === 'direct') {
        await parent.screenshot({ path: evidence + mode + '-callback.png' });
        await host.locator('.pm-browser-titlebar').screenshot({ path: evidence + mode + '-tabs.png' });
      }
      await parent.evaluate(() => { document.querySelector('output').textContent = '等待回调'; });
    }
    for (const [link, path] of [['独立页面', '/detached'], ['隔离页面', '/isolated']]) {
      await parent.getByRole('link', { name: link }).click();
      await expect(tabs).toHaveCount(2);
      await withChild(callback.origin + path, async child => {
        assert.equal(await child.evaluate(() => window.opener === null), true);
      });
      await tabs.last().locator('..').getByRole('button').click();
      await expect(tabs).toHaveCount(1);
    }
    submissions.length = 0;
    await parent.getByRole('button', { name: '提交测试表单' }).click();
    await expect(tabs).toHaveCount(2);
    await expect.poll(() => submissions).toEqual([['POST', 'state=fixture']]);
    await tabs.last().locator('..').getByRole('button').click();
    await expect(tabs).toHaveCount(1);
    console.log(mode + ' passed direct and blank-first callbacks, close, noopener, COOP and form POST');
  } finally { await engine.close(); }
}

async function verifyManaged(host) {
  const threadId = crypto.randomUUID();
  const request = (command, tabId) => host.evaluate(request =>
    window.__TAURI_INTERNALS__.invoke('codex_gui_browser', { request }), { threadId, command, tabId });
  const { tab } = await request({ action: 'open', url: site.origin + '/', requestId: crypto.randomUUID() });
  try {
    await withChild(site.origin + '/', async parent => {
      await parent.locator('#blank').evaluate(button => button.click());
      await expect.poll(async () => (await request({ action: 'list' })).tabs.length).toBe(2);
      await withChild(callback.origin + '/authorize', async child => {
        assert.equal(await child.evaluate(() => !!window.opener), true);
        await child.getByRole('button').evaluate(button => button.click());
      });
      await expect(parent.locator('output')).toHaveText('已收到授权页回调');
      await expect.poll(async () => (await request({ action: 'list' })).tabs.map(entry => entry.id)).toEqual([tab.id]);
    });
    console.log('Conversation browser preserved the blank-first callback and removed the closed tab');
  } finally { await request({ action: 'close' }, tab.id); }
}

let browser;
try {
  await mkdir(evidence, { recursive: true });
  browser = await chromium.connectOverCDP('http://127.0.0.1:' + (managed ? 9367 : 9355));
  const harness = managed ? 'website-tabs-harness' : 'browser-data-harness';
  const host = browser.contexts()[0].pages().find(p => p.url().includes(harness));
  assert.ok(host);
  if (managed) await verifyManaged(host);
  else for (const mode of ['local', 'remote']) await verify(host, mode);
} finally { await browser?.close(); site.close(); callback.close(); }
