import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { build } from 'esbuild';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';

const office = new URL('../../../shared/file-preview/office/frameDocument.ts', import.meta.url);
const host = await build({ entryPoints: [fileURLToPath(office)], format: 'esm', write: false });
const { frameDocument } = await import('data:text/javascript,' + encodeURIComponent(host.outputFiles[0].text));
const sample = new URL('../../../apps/desktop/e2e/fixtures/milestones.pptx', import.meta.url);
const origin = 'http://tauri.localhost/';
const config = JSON.parse(await readFile(new URL('../../../apps/desktop/src-tauri/tauri.conf.json', import.meta.url)));
const csp = Object.entries(config.app.security.csp).map(([key, value]) => key + ' ' + value).join('; ');

export async function touchInput(page) {
  const session = await page.context().newCDPSession(page);
  const touch = (type, ...points) => session.send('Input.dispatchTouchEvent', {
    type: 'touch' + type, touchPoints: points.map(([x, y], id) => ({ x, y, id })),
  });
  const drag = async (from, to, finish = 'End') => {
    await touch('Start', from);
    await touch('Move', [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2]);
    await touch('Move', to);
    await touch(finish);
  };
  return { touch, drag };
}

/** Exercise the same opaque frame and CSP as the app. Never permit a network fallback. */
export async function openFrame(t, { source, mobile = false, preview = false, file = sample }) {
  const args = ['--blink-settings=caretBrowsingEnabled=true'];
  const browser = await chromium.launch(testBrowserLaunchOptions({ args, ignoreDefaultArgs: ['--hide-scrollbars'] }));
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width: mobile ? 390 : 1366, height: 742 }, hasTouch: mobile, isMobile: mobile,
  });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const url = origin + 'assets/office/office-' + (preview ? 'pptx' : 'presentation') + '-test.js';
  const body = '<meta name="viewport" content="width=device-width,initial-scale=1">'
    + '<style>*{margin:0;border:0}iframe{width:100%;height:100vh}</style><iframe sandbox="allow-scripts"></iframe>';
  await page.route('**/*', route => {
    if (route.request().url() === origin) return route.fulfill({
      body, contentType: 'text/html', headers: { 'Content-Security-Policy': csp },
    });
    if (route.request().url() === url) return route.fulfill({ body: source, contentType: 'text/javascript' });
    errors.push('Unexpected request ' + route.request().url());
    return route.abort();
  });
  await page.goto(origin);
  await page.evaluate(async ({ html, bytes, preview }) => {
    const iframe = document.querySelector('iframe');
    const loaded = new Promise(resolve => { iframe.onload = resolve; });
    iframe.srcdoc = html;
    await loaded;
    const { port1, port2 } = new MessageChannel();
    window.events = [];
    port1.onmessage = event => window.events.push(event.data);
    window.send = data => port1.postMessage(data);
    const file = bytes && new Uint8Array(bytes).buffer;
    const settings = { language: 'zh-CN', dark: false, accent: '#087f65', muted: '#657572', fontScale: 1 };
    const message = preview ? { type: 'office-file', bytes: file }
      : { type: 'open-presentation', name: 'sample.pptx', file, slide: 1, settings };
    iframe.contentWindow.postMessage(message, '*', file ? [port2, file] : [port2]);
  }, { html: frameDocument({ url, format: preview ? 'pptx' : 'presentation' }),
    bytes: file && [...(file instanceof Uint8Array ? file : await readFile(file))], preview });
  await page.waitForFunction(() => window.events.some(e => e.type === 'loaded' || e.count && !e.type || e.failed
    || e.type === 'failed'));
  assert.equal(await page.evaluate(() => window.events.some(e => e.failed || e.type === 'failed')), false);
  const frame = page.frameLocator('iframe');
  return { page, frame, errors };
}
