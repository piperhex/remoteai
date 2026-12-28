// Run from apps/desktop with the Windows codex_switch_lib_tests executable.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, rmdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium, expect as baseExpect } from '@playwright/test';
import { createServer as createViteServer } from 'vite';
import { testBrowserArguments } from '../../../scripts/test-browser.mjs';

if (process.platform !== 'win32' || !process.argv[2]) throw Error('Expected the Windows Rust test executable.');
const executable = resolve(process.argv[2]);
const output = fileURLToPath(new URL('../../../.codex-tmp/browser-file-address/', import.meta.url));
await mkdir(output, { recursive: true });
const directory = await mkdtemp(join(output, 'My Downloads '));
const name = '滴滴电子发票.pdf';
const pdf = join(directory, name);
const note = join(directory, '开票记录 #1 100%20.md');
const expect = baseExpect.configure({ timeout: 60_000 });

async function debugPort() {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  server.close();
  await once(server, 'close');
  return String(port);
}

function startPreview(port) {
  const env = { ...process.env, FILE_PREVIEW_SMOKE_PATH: note, WEBSITE_PREVIEW_DEBUG_PORT: port,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: testBrowserArguments([
      '--blink-settings=caretBrowsingEnabled=true',
    ]).join(' '),
  };
  delete env.WEBVIEW2_USER_DATA_FOLDER;
  return spawn(executable, ['--ignored', '--nocapture', '--exact',
    'codex_gui::file_preview::native_smoke::opens_real_webview_preview'], { windowsHide: true, stdio: 'inherit', env });
}

async function verify(page, mode, sidebar) {
  const label = 'windows-' + mode + (sidebar ? '-sidebar-dark-20px' : '-main-light-14px');
  await page.setViewportSize({ width: sidebar ? 980 : 1440, height: 900 });
  const query = 'mode=' + mode + (sidebar ? '&sidebar=1&dark=1&font=20' : '');
  await page.goto('http://127.0.0.1:1489/e2e/browser-bookmarks-harness.html?' + query,
    { waitUntil: 'domcontentloaded', timeout: 90_000 });
  const address = page.getByLabel('页面地址', { exact: true });
  const capture = state => page.screenshot({ path: join(output, label + '-' + state + '.png'),
    animations: 'disabled', caret: 'initial' });
  const canvas = page.locator('.file-pdf-page[data-pdf-page="1"] canvas');
  await address.focus();
  await page.keyboard.insertText(pdf);
  await expect(address).toHaveValue(pdf);
  await expect(address).not.toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
  await capture('path');
  await address.press('Enter');
  await expect(address).toHaveValue(pathToFileURL(pdf).href);
  await expect(page.getByRole('region', { name, exact: true })).toBeVisible();
  await expect(canvas).toBeInViewport();
  await capture('pdf');
  const original = await canvas.elementHandle();
  const reload = page.getByRole('button', { name: '刷新', exact: true });
  await expect(reload).toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
  await reload.click();
  await expect.poll(() => original.evaluate(node => node.isConnected)).toBe(false);
  await expect(canvas).toBeInViewport();
  await address.fill('"' + note + '"');
  await address.press('Enter');
  await expect(address).toHaveValue(pathToFileURL(note).href);
  await expect(page.getByRole('heading', { name: 'Local preview' })).toBeVisible();
  await capture('quoted');
  await page.getByRole('button', { name: '后退', exact: true }).click();
  await expect(address).toHaveValue(pathToFileURL(pdf).href);
  await expect(canvas).toBeInViewport();
  await page.getByRole('button', { name: '前进', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Local preview' })).toBeVisible();
  await address.fill(join(directory, 'missing file.pdf'));
  await address.press('Enter');
  await expect(page.getByRole('status').filter({ hasText: '文件暂时无法读取' })).toBeVisible();
  await capture('missing');
  await address.fill('\\\\server\\My Files\\' + name);
  await address.press('Enter');
  await expect(address).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByRole('alert')).toContainText('文件路径');
  await capture('invalid');
  console.log('PASS', label);
}

let vite, native, browser, page;
try {
  // The Rust smoke window loads the fixture on this exact loopback port.
  vite = await createViteServer({ configFile: 'scripts/vite.browser-bookmarks.config.ts',
    server: { host: '127.0.0.1', port: 1489, strictPort: true } });
  await vite.listen();
  const { samplePdf } = await vite.ssrLoadModule('/e2e/preview-samples.ts');
  await writeFile(pdf, samplePdf());
  await writeFile(note, '# Local preview\n');
  const port = await debugPort();
  const debug = 'http://127.0.0.1:' + port;
  native = startPreview(port);
  await once(native, 'spawn');
  await expect.poll(async () => {
    try { return (await fetch(debug + '/json/version')).ok; } catch { return false; }
  }).toBe(true);
  browser = await chromium.connectOverCDP(debug);
  await expect.poll(() => {
    page = browser.contexts()[0].pages().find(candidate => candidate.url().includes('file-preview-harness'));
    return Boolean(page);
  }).toBe(true);
  for (const mode of ['local', 'remote']) {
    for (const sidebar of [false, true]) await verify(page, mode, sidebar);
  }
} catch (error) {
  await page?.screenshot({ path: join(output, 'failed.png') });
  throw error;
} finally {
  await browser?.close();
  native?.kill();
  await vite?.close();
  await rm(pdf, { force: true });
  await rm(note, { force: true });
  await rmdir(directory);
}
