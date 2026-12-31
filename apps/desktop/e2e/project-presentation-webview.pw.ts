import { expect, test, webkit, type Page } from '@playwright/test';
import { createRequire } from 'node:module';
import { copyFileSync, existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { strFromU8, unzipSync } from 'fflate';
import { editorService } from '../../../scripts/project-editor-harness/client.mjs';
import type { BrowserHostMessage, BrowserSettings } from '../../../shared/project-browser/nativeBridge';
import type { DocumentsSnapshot } from '../../../shared/project-browser/documents';
import { edit, evidence, fixture, name, reader, save, start, title } from './project-presentation-support';

const require = createRequire(import.meta.url);
const { handleBrowserRequest } = require('../../../shared/project-browser/nativeBridge') as
  typeof import('../../../shared/project-browser/nativeBridge');
const { createProjectBrowserClient } = require('../../../shared/project-browser/protocol') as
  typeof import('../../../shared/project-browser/protocol');

function slide(bytes: Uint8Array) {
  return strFromU8(unzipSync(bytes)['ppt/slides/slide1.xml']);
}

// Playwright WebKit has no touchscreen drag API. Dispatch the touch sequence inside the packaged frame.
async function swipe(page: Page, from: number, to: number) {
  const paper = reader(page).locator('#paper');
  const send = (type: string, clientX: number) => {
    const finger = { identifier: 1, clientX, clientY: 70 };
    return paper.dispatchEvent(type, { touches: type === 'touchend' ? [] : [finger], changedTouches: [finger] });
  };
  await send('touchstart', from);
  await send('touchmove', (from + to) / 2);
  await send('touchend', to);
}

test('the packaged native browser can recover a draft offline, export a copy and save after reconnecting', async () => {
  test.setTimeout(180_000);
  const asset = process.env.PROJECT_BROWSER_TEST_ASSET
    ?? fileURLToPath(new URL('../../native/assets/project-browser.html', import.meta.url));
  const native = resolve(dirname(asset), '..');
  test.skip(!process.env.PROJECT_BROWSER_TEST_ASSET && !existsSync(resolve(native, 'package.json')),
    'The optional Native submodule is not initialized');
  const scripts = process.env.PROJECT_PPT_TEST_SCRIPTS ?? resolve(native, 'vendor/packages/ppt');
  const html = readFileSync(asset, 'utf8');
  const target = resolve('../../.codex-tmp/presentation-harness');
  execFileSync('cargo', ['build', '--locked', '--target-dir', target, '--manifest-path',
    '../../scripts/project-editor-harness/Cargo.toml'], { windowsHide: true });
  const cwd = mkdtempSync(test.info().outputPath('presentation-'));
  const path = resolve(cwd, name);
  copyFileSync(fixture, path);
  const browser = await webkit.launch();
  const suffix = process.platform === 'win32' ? '.exe' : '';
  const service = editorService(resolve(target, 'debug/project-editor-harness' + suffix));
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const client = createProjectBrowserClient(async request => {
      if (request.operation === 'projectFiles') return {
        directory: cwd, parent: null, truncated: false, entries: [{ path, name, directory: false }],
      };
      const reply = await service.request({ ...request, cwd, path });
      return { ...reply.data, path };
    });
    let snapshot: DocumentsSnapshot | undefined;
    let closed = false;
    let copy: Uint8Array | undefined;
    const settings: BrowserSettings = { type: 'settings', cwd, connected: true, language: 'zh',
      labels: {}, theme: {}, fontScale: 1, autoSaveDelay: 0 };
    const emit = (m: BrowserHostMessage) => page.evaluate(msg => window.projectBrowserMessage(msg), m);
    const capture = (state: string) => page.screenshot({ path: resolve(evidence, 'webkit-' + state + '.png'),
      caret: 'initial', animations: 'disabled' });
    await page.exposeFunction('nativeBrowserRequest', async (raw: string) => {
      const msg = JSON.parse(raw);
      if (msg.type === 'ready') return emit({ ...settings, snapshot });
      if (msg.type === 'snapshot') { snapshot = msg.snapshot; return emit({ type: 'snapshotAck', id: msg.id }); }
      if (msg.type === 'closed') { snapshot = msg.snapshot; closed = true; return; }
      const reply = await handleBrowserRequest(raw, { client, cwd, connected: settings.connected,
        officeScript: async format =>
          readFileSync(resolve(scripts, format === 'pptx' ? 'preview.txt' : 'editor.txt'), 'utf8'),
        savePresentationCopy: async (_, bytes) => { copy = bytes; return true; },
      });
      if (reply) await emit(reply);
    });
    await page.addInitScript(() => {
      window.ReactNativeWebView = { postMessage: raw => { void window.nativeBrowserRequest(raw); } };
    });
    await page.route('**/presentation.html', route => route.fulfill({ contentType: 'text/html', body: html }));
    await page.goto('http://localhost/presentation.html');
    await page.getByRole('treeitem', { name }).tap();
    await expect(reader(page).getByText('项目进度 / Milestones')).toBeVisible({ timeout: 25_000 });
    await expect(page.locator('.office-tools .office-edit')).toBeEnabled();
    // The embedded chart is decoded separately from the slide text in WebKit.
    await expect.poll(() => reader(page).locator('img').evaluateAll(images =>
      images.some(image => image instanceof HTMLImageElement && image.complete && image.naturalWidth > 0))).toBe(true);
    await capture('preview');
    await swipe(page, 310, 80);
    await expect(page.locator('.office-tools [role=status]')).toHaveText('2 / 2');
    await expect(reader(page).getByText('交付清单 / Review')).toBeVisible();
    await capture('swipe-left');
    await swipe(page, 80, 310);
    await expect(page.locator('.office-tools [role=status]')).toHaveText('1 / 2');
    await expect(reader(page).getByText('项目进度 / Milestones')).toBeVisible();
    await capture('swipe-right');
    await start(page);
    const text = '项目状态 / WebKit';
    await edit(page, '项目进度', text);
    await capture('edit');
    await emit({ type: 'close' });
    await expect.poll(() => closed, { timeout: 20_000 }).toBe(true);
    const draft = snapshot?.tabs[0]?.presentation;
    expect(draft?.dirty).toBe(true);
    expect(slide(Buffer.from(draft!.data!, 'base64'))).toContain(text);
    expect(readFileSync(path).equals(readFileSync(fixture))).toBe(true);
    settings.connected = false;
    settings.fontScale = 1.3;
    settings.themeMode = 'dark';
    settings.theme = { '--panel': '#181b1f', '--ink': '#f1f4f5', '--muted': '#babfc3', '--line': '#42474a',
      '--bg': '#131517', '--green': '#60cfb3', '--browser-on-accent': '#10201d' };
    await page.reload();
    await expect(title(page, text)).toBeVisible({ timeout: 25_000 });
    await expect(save(page)).toBeDisabled();
    await page.getByRole('button', { name: '另存副本', exact: true }).tap();
    await expect.poll(() => copy && slide(copy)).toContain(text);
    expect(readFileSync(path).equals(readFileSync(fixture))).toBe(true);
    await capture('offline');
    settings.connected = true;
    await emit(settings);
    await save(page).tap();
    await expect(page.locator('.pf-status')).toContainText('已保存', { timeout: 15_000 });
    expect(slide(readFileSync(path))).toContain(text);
    await capture('saved');
    await page.getByRole('button', { name: '重新加载文件' }).tap();
    await expect(reader(page).getByText(text)).toBeVisible({ timeout: 25_000 });
  } finally { service.close(); await browser.close(); }
});
