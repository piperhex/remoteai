import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium, expect as baseExpect } from '@playwright/test';
import { testBrowserArguments } from '../../../scripts/test-browser.mjs';
import { probe } from './browser-context-menu-checks.mjs';
import { verifyReferenceCapture } from './browser-reference-capture-checks.mjs';
import { closeFocusedTab, holdSelection, readMenu, select, verifyNativeAnnotation, verifyPreservedMenus } from './browser-page-menu-native-checks.mjs';

const executable = process.argv[2];
const captureOnly = process.argv[4] === 'capture';
if (!executable) throw new Error('Pass the native test executable; start desktop Vite on port 1552.');
const expect = baseExpect.configure({ timeout: 20_000 });
const output = fileURLToPath(new URL('../../../.codex-tmp/browser-page-menu-native/', import.meta.url));
await mkdir(output, { recursive: true });
const server = createServer((request, response) => {
  response.setHeader('Content-Type', 'text/html; charset=utf-8');
  if (request.url === '/frame') { response.end('<p id="frame-target">iframe 内的检查目标</p>'); return; }
  response.end(`<!doctype html><html><meta charset="utf-8"><title>项目交付</title>
    <style>body{margin:0;padding:24px;background:#eff5f2;color:#234335;font:18px/1.6 sans-serif;user-select:none}
    #copy-target,input{user-select:text}
    #page-target{padding:20px;background:#235e4c;color:white}img{width:120px;height:80px}iframe{width:260px;height:70px}</style>
    <h2 id="page-target">项目交付 · ${request.url === '/second' ? '第二页' : '首页'}</h2>
    <p><span id="copy-target">季度报告 &amp; 交付时间</span></p>
    <p><a id="link-target" href="/second">下一页</a></p><p><input id="input-target" value="保留的输入内容"></p>
    <img id="image-target" alt="测试图片" src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='120' height='80'%3E%3Crect width='120' height='80' fill='%233a9473'/%3E%3C/svg%3E">
    <iframe src="/frame"></iframe></html>`);
});
await new Promise(resolve => server.listen(18336, '127.0.0.1', resolve));
const native = spawn(executable, ['provider_browser::automation::tests::opens_conversation_browser',
  '--exact', '--ignored', '--nocapture', '--test-threads=1'], { windowsHide: true, stdio: 'pipe', env: {
  ...process.env, BROWSER_TEST_IDENTIFIER: 'dev.codex.switch.page-menu-smoke',
  BROWSER_TEST_DEBUG_PORT: '9403', BROWSER_TEST_CHILD_DEBUG_PORT: '9404',
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: testBrowserArguments().join(' '),
} });
let log = '', browser, children;
native.stdout.on('data', data => { log += data; }); native.stderr.on('data', data => { log += data; });
try {
  await expect.poll(async () => {
    try { return (await fetch('http://127.0.0.1:9403/json/version')).ok; } catch { return false; }
  }, { timeout: 60_000 }).toBe(true);
  browser = await chromium.connectOverCDP('http://127.0.0.1:9403');
  const page = browser.contexts()[0].pages()[0];
  await page.waitForURL(/\/e2e\/website-tabs-harness\.html/, { waitUntil: 'domcontentloaded' });
  page.on('console', message => { if (message.type() === 'error') log += `\nHOST ${message.text()}`; });
  page.on('pageerror', error => { log += `\nHOST ${error.message}`; });
  const results = [];
  for (const mode of ['local', 'remote']) for (const kind of ['provider', 'conversation']) {
    if (process.argv[3] && mode !== process.argv[3]) continue;
    if (captureOnly && kind !== 'provider') continue;
    const dark = mode === 'remote';
    const label = `windows-${mode}-${kind}-${dark ? 'dark-narrow-20px' : 'light-wide-14px'}`;
    await page.goto(`http://127.0.0.1:1552/e2e/browser-page-menu-harness.html?mode=${mode}&kind=${kind}${dark ? '&dark' : ''}`);
    await page.evaluate(size => window.__TAURI_INTERNALS__.invoke('fixture_size', size),
      { width: dark ? 950 : 1400, height: 900 });
    await page.getByRole('button', { name: '打开网页', exact: true }).click();
    await expect.poll(async () => {
      try { return (await fetch('http://127.0.0.1:9404/json/version')).ok; } catch { return false; }
    }).toBe(true);
    await children?.close(); children = await chromium.connectOverCDP('http://127.0.0.1:9404');
    let child;
    await expect.poll(() => {
      child = children.contexts().flatMap(context => context.pages()).find(entry => entry.url() === `http://127.0.0.1:18336/${mode}/${kind}`);
      return !!child;
    }).toBe(true);
    await expect(child.locator('#page-target')).toBeVisible(); probe(native.pid, 'prepare');
    const id = (await page.locator('.browser-tab-selected').getAttribute('id')).replace('page-', '');
    await expect.poll(() => page.evaluate(async label =>
      (await window.__TAURI_INTERNALS__.invoke('annotation_menu_fixture', { label }))?.enabled,
    `${kind}-browser-${id}`)).toBe(true);
    if (!captureOnly) {
      if (mode === 'local' && kind === 'provider') await verifyPreservedMenus({ page, child, pid: native.pid });
      await verifySelectionSearch({ page, child, children, id, kind, label });
      const selected = child.locator('#copy-target');
      await selected.evaluate(element => {
        const range = document.createRange(); range.selectNodeContents(element);
        getSelection().removeAllRanges(); getSelection().addRange(range);
      });
      await selected.click({ button: 'right' });
      expect((await readMenu(native.pid)).items.slice(0, 3)).toEqual(['引用选中文本', '引用网页', '截图并标注']);
      probe(native.pid, 'read', `${output}/${label}-selection.png`);
      select(native.pid, 0);
      await expect(page.getByTestId('page-quote')).toHaveText(await selected.textContent());
      await expect(page.getByTestId('page-quote')).not.toHaveAttribute('data-tab-id');
      await child.evaluate(() => getSelection().removeAllRanges());
      await verifyNativeAnnotation({ page, child, pid: native.pid, output, label, touch: mode === 'remote' && kind === 'provider' });
    }
    if (kind === 'provider') {
      await verifyReferenceCapture({ page, child, pid: native.pid, output, label });
      console.log('PASS quoted manual tab capture', label);
      if (captureOnly) {
        results.push({ mode, kind, dark, referenceCapture: true });
        continue;
      }
    }
    await closeFocusedTab({ page, pid: native.pid });
    await expect(page.locator('[id="page-' + id + '"]')).toHaveCount(0);
    results.push({ mode, kind, dark, annotation: true, reference: true, closeShortcut: true, disabled: true }); console.log('PASS', label);
    if (kind === 'conversation') await page.evaluate(async () => {
      const request = { threadId: 'page-menu-' + new URLSearchParams(location.search).get('mode'), command: { action: 'list' } };
      const reply = await window.__TAURI_INTERNALS__.invoke('codex_gui_browser', { request });
      for (const tab of reply.tabs ?? []) await window.__TAURI_INTERNALS__.invoke('codex_gui_browser', {
        request: { ...request, tabId: tab.id, command: { action: 'close' } },
      });
    });
  }
  await writeFile(`${output}/results.json`, JSON.stringify(results, null, 2));
} finally {
  await writeFile(`${output}/native.log`, log);
  await children?.close(); await browser?.close(); native.kill(); server.closeAllConnections(); server.close();
}

async function verifySelectionSearch({ page, child, children, id, kind, label }) {
  const selection = child.locator('#copy-target');
  const query = await selection.textContent();
  const template = 'http://127.0.0.1:18336/search?q=%s';
  const original = await child.evaluate(() => performance.timeOrigin);
  const setEngine = value => page.evaluate(value => {
    const key = 'remoteai:browser-search-engine';
    localStorage.setItem(key, value);
    dispatchEvent(new StorageEvent('storage', { storageArea: localStorage, key }));
  }, value);
  await setEngine(JSON.stringify({ selected: 'custom-fixture', custom: [{ id: 'custom-fixture', name: '资料库', template }] }));
  await expect.poll(() => page.evaluate(async label =>
    (await window.__TAURI_INTERNALS__.invoke('annotation_menu_fixture', { label }))?.searchLabel?.[0],
  `${kind}-browser-${id}`)).toContain('资料库');
  await selection.evaluate(node => {
    const range = document.createRange(); range.selectNodeContents(node);
    getSelection().removeAllRanges(); getSelection().addRange(range);
  });
  if (label.startsWith('windows-remote-provider')) {
    await holdSelection({ child, selection, pid: native.pid });
  } else await selection.click({ button: 'right' });
  const menu = await readMenu(native.pid);
  const index = menu.items.indexOf(`用资料库搜索“${query.replaceAll('&', '&&')}”`);
  expect(index, menu.items.join(' | ')).toBeGreaterThan(0);
  expect(menu.items[index - 1]).toMatch(/复制指向|Copy link to highlight/i);
  probe(native.pid, 'read', `${output}/${label}-search.png`);
  select(native.pid, index);
  const destination = template.replace('%s', encodeURIComponent(query));
  await expect(page.getByRole('combobox', { name: '页面地址' })).toHaveValue(destination);
  await expect.poll(() => { try { probe(native.pid); return true; } catch { return false; } }).toBe(false);
  await expect.poll(() => children.contexts().flatMap(context => context.pages()).map(tab => tab.url())).toContain(destination);
  await page.locator('.pm-browser-tab.active button[aria-label]').click();
  await expect(page.locator('.browser-tab-selected')).toHaveAttribute('id', 'page-' + id);
  expect(await child.evaluate(() => performance.timeOrigin)).toBe(original);
  await setEngine('google');
  console.log('PASS selection search', label);
}
