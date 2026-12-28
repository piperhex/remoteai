// After a desktop production build, run from apps/desktop with the Windows codex_switch_lib_tests
// executable as the first argument. Pass a different build output directory as the second argument.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium, expect as baseExpect } from '@playwright/test';
import { createServer as createViteServer, preview } from 'vite';
import { testBrowserArguments } from '../../../scripts/test-browser.mjs';
import { connectBrowserOverlay } from './browser-data-test-menu.mjs';

const expect = baseExpect.configure({ timeout: 40_000 });
if (process.platform !== 'win32' || !process.argv[2]) throw Error('Expected the Windows Rust test executable.');
const executable = resolve(process.argv[2]);
const output = resolve('../../.codex-tmp/desktop-open');
await mkdir(output, { recursive: true });
const home = await mkdtemp(join(output, 'profile-'));
const note = join(home, '本地 工作记录 #1.md');
const sheet = join(home, '区域销售.xlsx');
const pdfName = '行程 #1 100%20.PDF';
const pdfPath = join(home, pdfName);
const ticket = join(home, '车票.pdf');
const markdown = '# 本地工作记录\n\n本周工作已完成。\n';
await writeFile(note, markdown);
await copyFile('e2e/fixtures/regional-sales.xlsx', sheet);

async function maps(server) {
  const { xmindFixture, topicName } = await server.ssrLoadModule('/e2e/mind-map-archive.ts');
  const xmind = await xmindFixture();
  const source = resolve('../../shared/mind-map/rmind.ts').replaceAll('\\', '/');
  const { exportRmind } = await server.ssrLoadModule('/@fs/' + source);
  const tree = { id: 'plan', topic: '季度计划', children: [
    { id: 'research', topic: '用户调研' }, { id: 'release', topic: '上线准备' },
  ] };
  const rmind = await exportRmind({ tree, file: { name: '项目安排', active: tree.id }, state: {} },
    '项目安排', new AbortController().signal);
  return [[xmind.name, topicName, xmind.buffer], [rmind.name, tree.topic, Buffer.from(rmind.bytes)]];
}

async function bind(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
}

const fixtures = await createViteServer({ configFile: 'scripts/vite.config.ts',
  server: { middlewareMode: true, watch: null, hmr: false } });
let mapFixtures, pdfBytes;
try {
  mapFixtures = await maps(fixtures);
  const { samplePdf } = await fixtures.ssrLoadModule('/e2e/preview-samples.ts');
  pdfBytes = samplePdf();
  await writeFile(pdfPath, pdfBytes);
  await writeFile(ticket, pdfBytes);
}
finally { await fixtures.close(); }
const site = createServer((_request, response) => {
  response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  response.end('<title>项目进度</title><main><h1>项目进度</h1><p id="release">准备发布</p></main>');
});
async function unusedPort() {
  const debug = createServer();
  const port = await bind(debug);
  debug.close();
  await once(debug, 'close');
  return port;
}
const [debugPort, childPort, port] = await Promise.all([unusedPort(), unusedPort(), unusedPort()]);
const origin = 'http://127.0.0.1:' + debugPort;
const identifier = 'dev.codex.switch.open-test.' + randomUUID();
const env = { ...process.env,
  BROWSER_TEST_DEBUG_PORT: String(debugPort),
  BROWSER_TEST_CHILD_DEBUG_PORT: String(childPort),
  BROWSER_TEST_IDENTIFIER: identifier,
  DESKTOP_OPEN_TEST_PORT: String(port),
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: testBrowserArguments().join(' '),
};
// The host and unprivileged child require distinct WebView2 profiles. The unique application ID
// isolates both from installed applications, without overriding either of their data directories.
delete env.WEBVIEW2_USER_DATA_FOLDER;

// Rust's test runner accepts extra positional filters. The native plugin receives the full
// process argument vector, including the actual launch target, just as it does in the installer.
function launch(target) {
  return spawn(executable, ['--ignored', '--nocapture', '--exact',
    'provider_browser::automation::tests::opens_conversation_browser', target],
  { env, stdio: 'inherit', windowsHide: true });
}

async function relay(target) {
  const child = launch(target);
  const timer = setTimeout(() => child.kill(), 35_000);
  try { expect((await once(child, 'exit'))[0]).toBe(0); }
  finally { clearTimeout(timer); }
}

// The Rust fixture omits account services and the command that changes OS settings.
function localSession() {
  if (window.top !== window) return;
  localStorage.setItem('codex-switch:language', 'zh');
  localStorage.setItem('codex-switch:theme-mode', 'light');
}

let main, browser, page, childBrowser, overlay, vite;
try {
  // Start on a blank page so CDP can attach before the dashboard consumes the startup request.
  vite = await preview({ configFile: false, build: { outDir: resolve(process.argv[3] ?? 'dist') },
    preview: { host: '127.0.0.1', port, strictPort: true },
    plugins: [{ name: 'desktop-open-startup', configurePreviewServer(server) {
      server.middlewares.use('/e2e/website-tabs-harness.html', (_req, res) => {
        res.setHeader('Content-Type', 'text/html');
        res.end('<!doctype html><title>Remote AI</title>');
      });
    } }],
  });
  const url = 'http://127.0.0.1:' + await bind(site) + '/read.md?a=1&b=2#release';
  main = launch(note);
  await expect.poll(async () => {
    try { return (await fetch(origin + '/json/version')).ok; } catch { return false; }
  }).toBe(true);
  browser = await chromium.connectOverCDP(origin);
  const context = browser.contexts()[0];
  await expect.poll(() => {
    page = context.pages().find(p => p.url().includes('website-tabs-harness'));
    return Boolean(page);
  }).toBe(true);
  const errors = [];
  page.on('pageerror', error => errors.push(error.stack));
  // Keep the host window's native DPI. Emulation can give an out-of-process iframe a different scale.
  await page.addInitScript(localSession);
  await page.goto(vite.resolvedUrls.local[0], { waitUntil: 'domcontentloaded' });
  const capture = async state => {
    // Let the copy notice and the isolated fixture's account-service startup notices dismiss.
    await expect(page.getByText(/Command .* not found|已打开副本，编辑不会改动原文件。/)).toHaveCount(0);
    await page.screenshot({
      path: join(output, 'windows-' + state + '.png'), animations: 'disabled', caret: 'initial',
    });
  };
  await expect(page.frameLocator('.notes-editor').locator('.vditor-ir').first()).toContainText('本周工作已完成');
  await expect(page.getByText('无法打开导入详情，请重新点击导入链接。')).toHaveCount(0);
  await capture('startup-markdown');
  for (const [name, root, bytes] of mapFixtures) {
    const file = join(home, name);
    await writeFile(file, bytes);
    await relay(file);
    const editor = page.frameLocator('iframe[title="思维导图"]');
    await expect(editor.locator('.me-root .text')).toHaveText(root);
    await expect(editor.locator('#map-name')).toHaveText(name.replace(/\.[rx]mind$/i, ''));
    await expect(editor.locator('#export')).toBeInViewport();
    await expect(editor.locator('#sheets button').first()).toBeInViewport();
    await capture(name.split('.').at(-1).toLowerCase());
    expect(await readFile(file)).toEqual(bytes);
  }
  await relay(sheet);
  await expect(page.frameLocator('.workbook-editor').locator('.filename')).toHaveText('区域销售.xlsx');
  await expect(page.locator('.workbook-page')).toHaveAttribute('aria-busy', 'false');
  await capture('second-workbook');
  await relay(pdfPath);
  const browserPage = page.locator('.browser-main-page');
  await expect(browserPage.getByRole('combobox')).toHaveValue(pathToFileURL(pdfPath).href);
  const pdf = browserPage.locator('.browser-tab-selected .file-pdf-preview');
  await expect(pdf.locator('.file-pdf-pages')).toHaveAccessibleName(pdfName);
  await expect(pdf.locator('.file-pdf-page[data-pdf-page="1"] canvas')).toBeInViewport();
  await capture('second-pdf');
  await pdf.getByRole('button', { name: '下一页', exact: true }).click();
  await expect(pdf.locator('.file-pdf-pages')).toHaveAttribute('data-current-page', '2');
  await expect(pdf.locator('.file-pdf-page[data-pdf-page="2"] canvas')).toBeInViewport();
  await capture('second-pdf-page-2');
  await relay(ticket);
  await expect(browserPage.getByRole('combobox')).toHaveValue(pathToFileURL(ticket).href);
  await expect(pdf.locator('.file-pdf-page[data-pdf-page="1"] canvas')).toBeInViewport();
  await page.getByRole('tab', { name: pdfName, exact: true }).click();
  await expect(browserPage.getByRole('combobox')).toHaveValue(pathToFileURL(pdfPath).href);
  await expect(pdf.locator('.file-pdf-pages')).toHaveAttribute('data-current-page', '2');
  await expect(pdf.locator('.file-pdf-page[data-pdf-page="2"] canvas')).toBeInViewport();
  await capture('pdf-return');
  await relay(url);
  await expect(page.locator('.browser-main-page').getByRole('combobox')).toHaveValue(url);
  const childOrigin = 'http://127.0.0.1:' + childPort;
  await expect.poll(async () => {
    try { return (await fetch(childOrigin + '/json/version')).ok; } catch { return false; }
  }).toBe(true);
  childBrowser = await chromium.connectOverCDP(childOrigin);
  const child = () => childBrowser.contexts()[0].pages().find(p => p.url() === url);
  await expect.poll(() => Boolean(child())).toBe(true);
  await expect(child().getByRole('heading')).toHaveText('项目进度');
  await child().screenshot({ path: join(output, 'windows-website.png') });
  await expect(page.getByRole('tab', { name: '项目进度' })).toBeVisible();
  const current = await page.evaluate(() => window.__TAURI_INTERNALS__.invoke('is_default_browser'));
  expect(typeof current).toBe('boolean');
  await expect.poll(async () => (await (await fetch(origin + '/json/list')).json())
    .some(target => target.url.startsWith('about:blank#remoteai-browser-overlay'))).toBe(true);
  overlay = await connectBrowserOverlay(origin);
  await page.getByRole('button', { name: '浏览器设置', exact: true }).click();
  const settings = overlay.popup.locator('.browser-bookmark-settings-popup:visible');
  await expect(settings.getByRole('button', { name: current ? '已是默认浏览器' : '设置为默认浏览器' })).toBeVisible();
  await expect(settings).not.toHaveClass(/-appear|-enter/);
  await expect(settings).toHaveCSS('opacity', '1');
  await settings.screenshot({ path: join(output, 'windows-browser-settings.png'), animations: 'disabled' });
  const address = await page.locator('.browser-main-page').getByRole('combobox').boundingBox();
  const width = await page.evaluate(() => innerWidth);
  await page.screenshot({ path: join(output, 'windows-browser-toolbar.png'),
    clip: { x: 0, y: 0, width, height: Math.ceil(address.y + address.height + 12) } });
  expect(await readFile(note, 'utf8')).toBe(markdown);
  expect(await readFile(sheet)).toEqual(await readFile('e2e/fixtures/regional-sales.xlsx'));
  expect(await readFile(pdfPath)).toEqual(pdfBytes);
  expect(await readFile(ticket)).toEqual(pdfBytes);
  expect(errors).toEqual([]);
  console.log('Windows WebView2 opened six files, retained the PDF page and verified the browser settings.');
} catch (error) {
  if (browser) console.error('Native pages:', browser.contexts()[0].pages().map(p => p.url()));
  if (page && !page.isClosed()) await page.screenshot({ path: join(home, 'failure.png') });
  console.error('Native test output:', home);
  throw error;
} finally {
  await overlay?.connection.close();
  await childBrowser?.close();
  await browser?.close();
  if (main?.exitCode === null && !main.signalCode) {
    const exited = once(main, 'exit');
    main.kill();
    await exited;
  }
  site.closeAllConnections();
  site.close();
  await vite?.close();
  for (const base of [process.env.LOCALAPPDATA, process.env.APPDATA]) {
    if (!base) continue;
    const path = resolve(base, identifier);
    if (dirname(path) !== resolve(base)) throw Error('Unexpected WebView2 profile path.');
    await rm(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 });
  }
}
