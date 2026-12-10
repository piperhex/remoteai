import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium, expect as baseExpect } from '@playwright/test';
import { testBrowserArguments, testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';

// Build scripts/vite.browser-annotation.config.ts, then compile codex_switch_lib_tests with
// tauri/custom-protocol and TAURI_CONFIG.build.frontendDist set to ../../../.codex-tmp/browser-annotation-dist.
// Pass that test executable to this script. All browser state uses a dedicated test application identifier.
const executable = process.argv[2];
if (!executable) throw new Error('Pass a test executable built with tauri/custom-protocol and the annotation fixture assets.');
const expect = baseExpect.configure({ timeout: 20_000 });
const output = fileURLToPath(new URL('../../../.codex-tmp/browser-annotation-native/', import.meta.url));
const dist = new URL('../../../.codex-tmp/browser-annotation-dist/', import.meta.url);
await mkdir(output, { recursive: true });
let browser, viewers, page;
const native = spawn(executable, ['provider_browser::automation::tests::opens_conversation_browser',
  '--exact', '--ignored', '--nocapture', '--test-threads=1'], { windowsHide: true, stdio: 'pipe', env: {
  ...process.env, BROWSER_TEST_DEBUG_PORT: '9397', BROWSER_TEST_CHILD_DEBUG_PORT: '9398',
  BROWSER_TEST_IDENTIFIER: 'dev.codex.switch.browser-annotation-smoke',
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: testBrowserArguments().join(' '),
} });
let nativeLog = '';
native.stdout.on('data', data => { nativeLog += data; });
native.stderr.on('data', data => { nativeLog += data; });
const request = input => page.evaluate(request => window.__TAURI_INTERNALS__.invoke('codex_gui_browser', { request }), input);
const bridge = createServer(async (incoming, response) => {
  response.setHeader('Access-Control-Allow-Origin', 'http://127.0.0.1:1598');
  try {
    let body = ''; for await (const chunk of incoming) body += chunk;
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify(await request(JSON.parse(body))));
  } catch (error) { response.writeHead(500); response.end(String(error)); }
});
const assets = createServer(async (incoming, response) => {
  try {
    const path = new URL(incoming.url, 'http://fixture').pathname;
    if (!/^\/(?:assets\/[\w.-]+|image-editor\.js|e2e\/browser-annotation-native-harness\.html)$/.test(path)) {
      response.writeHead(404); response.end(); return;
    }
    const type = path.endsWith('.html') ? 'text/html' : path.endsWith('.css') ? 'text/css' : 'text/javascript';
    response.setHeader('Content-Type', `${type}; charset=utf-8`);
    response.end(await readFile(new URL(path.slice(1), dist)));
  } catch { response.writeHead(404); response.end(); }
});

async function expectPageImage(viewer) {
  await expect.poll(() => viewer.locator('.website-browser-stream').evaluate(image => {
    if (!image.complete || !image.naturalWidth) return false;
    const canvas = document.createElement('canvas'); canvas.width = 200; canvas.height = 150;
    const context = canvas.getContext('2d'); context.drawImage(image, 0, 0, 200, 150);
    const pixels = context.getImageData(0, 0, 200, 150).data;
    let colored = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      if (Math.max(...pixels.slice(i, i + 3)) - Math.min(...pixels.slice(i, i + 3)) > 50) colored++;
    }
    return colored > 100;
  })).toBe(true);
}

async function openWebsite(viewer, { mode, entry, dark, label }) {
  const origin = mode === 'local' ? 'http://tauri.localhost' : 'http://127.0.0.1:1598';
  if (mode !== 'local') await viewer.setViewportSize({ width: dark ? 1024 : 1440, height: 900 });
  await viewer.goto(`${origin}/e2e/browser-annotation-native-harness.html?mode=${mode}&entry=${entry}${dark ? '&dark' : ''}`);
  if (mode === 'local') await page.evaluate(size => window.__TAURI_INTERNALS__.invoke('fixture_size', size),
    { width: dark ? 1024 : 1440, height: 900 });
  await viewer.getByRole('button', { name: '打开百度', exact: true }).click();
  const threadId = `annotation-${mode}-${entry}`;
  let tab;
  await expect.poll(async () => {
    tab = (await request({ threadId, command: { action: 'list' } })).tabs?.[0];
    return tab?.title;
  }).toContain('百度');
  await expect.poll(async () => JSON.stringify((await request({ threadId, tabId: tab.id,
    command: { action: 'snapshot' } })).result)).toContain('百度一下');
  if (mode !== 'local') await expectPageImage(viewer);
  const original = (await request({ threadId, tabId: tab.id, command: { action: 'screenshot' } })).result.image;
  await writeFile(`${output}/${label}-baidu.jpg`, Buffer.from(original.data, 'base64'));
  return { threadId, tabId: tab.id };
}

async function openAnnotationMenu(viewer, mode) {
  await viewer.getByRole('button', { name: '浏览器设置', exact: true }).click();
  let menu = viewer;
  if (mode === 'local') {
    await expect.poll(async () => (await fetch('http://127.0.0.1:9397/json/list').then(r => r.json()))
      .some(item => item.url.startsWith('about:blank#remoteai-browser-overlay'))).toBe(true);
    await browser.close(); browser = await chromium.connectOverCDP('http://127.0.0.1:9397');
    page = browser.contexts()[0].pages().find(item => item.url().startsWith('http://tauri.localhost'));
    viewer = page;
    menu = browser.contexts()[0].pages().find(item => item.url().startsWith('about:blank#remoteai-browser-overlay'));
  }
  return { viewer, menu };
}

async function verifyAnnotation({ viewer, menu, mode, label }) {
  const annotate = menu.getByRole('button', { name: '截图并标注网页', exact: true });
  await expect(annotate).toBeEnabled();
  await annotate.click();
  // This must stay in the application document, even when the menu lives in a native popup.
  const editor = viewer.frameLocator('iframe[title="图片标注"]');
  const done = editor.getByRole('button', { name: '完成', exact: true });
  await expect(done).toBeEnabled();
  if (menu !== viewer) await expect(menu.locator('iframe[title="图片标注"]')).toHaveCount(0);
  await editor.getByRole('button', { name: '取消', exact: true }).click();
  await expect(viewer.locator('iframe[title="图片标注"]')).toHaveCount(0);
  if (mode !== 'local') await expectPageImage(viewer);
  await viewer.getByRole('button', { name: '浏览器设置', exact: true }).click();
  await annotate.click(); await expect(done).toBeEnabled();
  const canvas = editor.locator('canvas');
  const before = await canvas.evaluate(node => node.toDataURL());
  const box = await canvas.boundingBox();
  await viewer.mouse.move(box.x + box.width * .25, box.y + box.height * .25);
  await viewer.mouse.down();
  await viewer.mouse.move(box.x + box.width * .7, box.y + box.height * .5, { steps: 12 });
  await viewer.mouse.up();
  expect(await canvas.evaluate(node => node.toDataURL())).not.toBe(before);
  await viewer.screenshot({ path: `${output}/${label}-editor.png` });
  await done.click();
  await expect(viewer.locator('iframe[title="图片标注"]')).toHaveCount(0);
  await expect(viewer.getByRole('textbox', { name: '消息', exact: true })).toHaveValue('请查看我圈出的内容');
  await expect(viewer.locator('[aria-label="图片附件"] img')).toHaveCount(1);
  await viewer.screenshot({ path: `${output}/${label}-draft.png` });
}

async function verify(viewer, mode, entry, dark) {
  const label = `${mode}-${entry}-${dark ? 'dark-narrow' : 'light-wide'}`;
  const tab = await openWebsite(viewer, { mode, entry, dark, label });
  const editorHost = await openAnnotationMenu(viewer, mode);
  await verifyAnnotation({ ...editorHost, mode, label });
  await request({ ...tab, command: { action: 'close' } });
  return { mode, entry, dark, liveWebsite: 'https://www.baidu.com/', loaded: true, edited: true, draft: true };
}

try {
  await Promise.all([new Promise(resolve => bridge.listen(1599, '127.0.0.1', resolve)),
    new Promise(resolve => assets.listen(1598, '127.0.0.1', resolve))]);
  await expect.poll(async () => {
    try { return (await fetch('http://127.0.0.1:9397/json/version')).ok; } catch { return false; }
  }, { timeout: 60_000 }).toBe(true);
  browser = await chromium.connectOverCDP('http://127.0.0.1:9397');
  page = browser.contexts()[0].pages()[0];
  viewers = await chromium.launch(testBrowserLaunchOptions());
  const results = [];
  for (const mode of ['local', 'remote', 'web']) for (const entry of ['standalone', 'agentHub']) {
    for (const dark of [false, true]) {
      const viewer = mode === 'local' ? page : await viewers.newPage();
      results.push(await verify(viewer, mode, entry, dark));
      console.log('Verified', mode, entry, dark ? 'dark narrow' : 'light wide');
      if (mode !== 'local') await viewer.close();
    }
  }
  await writeFile(`${output}/results.json`, JSON.stringify(results, null, 2));
} finally {
  await writeFile(`${output}/native.log`, nativeLog);
  await viewers?.close(); await browser?.close(); native.kill();
  bridge.closeAllConnections(); bridge.close(); assets.closeAllConnections(); assets.close();
}
