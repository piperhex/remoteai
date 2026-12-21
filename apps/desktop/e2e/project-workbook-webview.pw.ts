import { test, expect, webkit } from '@playwright/test';
import { createRequire } from 'node:module';
import { copyFileSync, mkdtempSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import type { BrowserHostMessage, BrowserSettings } from '../../../shared/project-browser/nativeBridge';
import type { DocumentsSnapshot } from '../../../shared/project-browser/documents';
import { editorService } from '../../../scripts/project-editor-harness/client.mjs';
import { cells, edit, formula, frame } from './workbooks-support';

const require = createRequire(import.meta.url);
const { handleBrowserRequest } = require('../../../shared/project-browser/nativeBridge') as
  typeof import('../../../shared/project-browser/nativeBridge');
const { createProjectBrowserClient } = require('../../../shared/project-browser/protocol') as
  typeof import('../../../shared/project-browser/protocol');

test('packaged native WebView restores workbook drafts offline and saves on reconnect in WebKit', async () => {
  test.setTimeout(150_000);
  const evidence = process.env.WORKBOOK_SCREENSHOTS || '../../.codex-tmp/workbook-evidence';
  const workbookScript = async () => readFileSync(process.env.PROJECT_WORKBOOK_TEST_SCRIPT
    ?? new URL('../../native/vendor/packages/xlsx-viewer/editor.txt', import.meta.url), 'utf8');
  const target = resolve('../../.codex-tmp/workbook-webkit-harness');
  execFileSync('cargo', ['build', '--target-dir', target, '--manifest-path', '../../scripts/project-editor-harness/Cargo.toml']);
  const cwd = mkdtempSync(test.info().outputPath('workbook-'));
  const path = resolve(cwd, '区域销售.xlsx');
  copyFileSync(resolve('e2e/fixtures/regional-sales.xlsx'), path);
  const browser = await webkit.launch();
  const service = editorService(resolve(target, 'debug/project-editor-harness' + (process.platform === 'win32' ? '.exe' : '')));
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const client = createProjectBrowserClient(async request => {
      if (request.operation === 'projectFiles') return { directory: cwd, parent: null, entries: [
        { path, name: '区域销售.xlsx', directory: false }] };
      return (await service.request({ ...request, cwd, path })).data;
    });
    let snapshot: DocumentsSnapshot | undefined;
    const settings: BrowserSettings = { type: 'settings', cwd, connected: true, language: 'zh',
      labels: {}, theme: {}, autoSaveDelay: 0 };
    const emit = (m: BrowserHostMessage) => page.evaluate(msg => window.projectBrowserMessage(msg), m);
    await page.exposeFunction('nativeBrowserRequest', async (raw: string) => {
      const msg = JSON.parse(raw);
      if (msg.type === 'ready') return emit({ ...settings, snapshot });
      if (msg.type === 'snapshot') { snapshot = msg.snapshot; return emit({ type: 'snapshotAck', id: msg.id }); }
      const reply = await handleBrowserRequest(raw, { client, cwd, connected: settings.connected, workbookScript });
      if (reply) await emit(reply);
    });
    await page.addInitScript(() => {
      window.ReactNativeWebView = { postMessage: raw => { void window.nativeBrowserRequest(raw); } };
    });
    const html = readFileSync(process.env.PROJECT_BROWSER_TEST_ASSET
      ?? new URL('../../native/assets/project-browser.html', import.meta.url), 'utf8');
    await page.route('**/workbook.html', route => route.fulfill({ contentType: 'text/html', body: html }));
    await page.goto('http://localhost/workbook.html');
    await page.getByRole('treeitem', { name: '区域销售.xlsx' }).tap();
    await expect(formula(page)).toBeVisible({ timeout: 25_000 });
    await edit(page, 'B2', '203');
    await expect.poll(() => snapshot?.tabs[0]?.workbook?.dirty).toBe(true);
    await expect.poll(() => cells(page, ['B2', 'D2'])).toEqual([203, 417]);
    await page.screenshot({ path: resolve(evidence, 'webkit-draft.png'), caret: 'initial' });
    settings.connected = false;
    await page.reload();
    await expect(page.getByRole('button', { name: '保存', exact: true })).toBeDisabled();
    await expect(formula(page)).toBeVisible({ timeout: 25_000 });
    await expect.poll(() => cells(page, ['B2', 'D2'])).toEqual([203, 417]);
    await page.screenshot({ path: resolve(evidence, 'webkit-offline.png'), caret: 'initial' });
    settings.connected = true;
    await emit(settings);
    await page.getByRole('button', { name: '保存', exact: true }).tap();
    await expect(page.locator('.pf-status')).toContainText('已保存');
    await frame(page).locator('.xst-tab').last().tap();
    await expect(frame(page).locator('.xst-active')).toHaveText('季度汇总');
    await page.screenshot({ path: resolve(evidence, 'webkit-saved.png'), caret: 'initial' });
  } finally { service.close(); await browser.close(); }
});
