import { expect, test, type Locator, type Page } from '@playwright/test';
import { previewSamples } from './preview-samples';
import { readFileSync } from 'node:fs';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';
import tauriConfig from '../src-tauri/tauri.conf.json' with { type: 'json' };

const previewTest = test.extend({
  launchOptions: testBrowserLaunchOptions({ args: ['--blink-settings=caretBrowsingEnabled=true'] }),
});

const documentUrl = 'file:///C:/project/page.html';
const imageName = '屏幕 截图.svg';
const imageUrl = `file:///C:/project/${encodeURIComponent(imageName)}`;
const workbookName = '月度绩效系数打分表（2025版） -12月.xlsx';
const workbookPath = `D:/项目资料/周报/1.绩效/${workbookName}`;
const workbook = readFileSync(new URL('./fixtures/regional-sales.xlsx', import.meta.url));
const reply = '已生成 **2026 年 12 月绩效表**，并填写了 2027 年 1 月工作计划。\n\n'
  + `:codex-file-citation{path="${workbookPath}" artifact_kind="workbook" purpose="output"}\n\n`
  + '已保留原表结构和格式，领导评分留空待评。\n\n'
  + '另附 :codex-file-citation{path="D:/项目资料/周报/填写说明.md" purpose="output"}。';
const navigation = readFileSync(
  new URL('../src-tauri/src/codex_gui/file_preview/navigation.js', import.meta.url), 'utf8');
const html = '<!doctype html><html><head><meta charset="utf-8"><style>'
  + 'body{font:14px/1.7 system-ui;padding:24px;color:#17382c;background:#f5f7f6}'
  + 'img{display:block;width:260px;max-width:100%;margin:16px 0;border-radius:12px}'
  + 'button{padding:8px 16px} .gap{height:360px}</style></head><body>'
  + '<h1>截图预览</h1><p>点击截图查看原图，使用后退回到此页面。</p>'
  + '<button onclick="this.textContent=\'已保留页面状态\'">保留页面状态</button><div class="gap"></div>'
  + `<a href="${encodeURIComponent(imageName)}" target="_blank"><img src="${encodeURIComponent(imageName)}"`
  + ' alt="第一张截图"></a><a href="second.svg" download><img src="second.svg" alt="第二张截图"></a>'
  + '<script>try{parent.document.body.dataset.escaped="yes"}catch{document.body.dataset.isolated="yes"}</script>'
  + '</body></html>';

async function checkCitationMenu(page: Page, file: Locator, capture: (state: string) => Promise<unknown>) {
  const menu = page.getByRole('menu');
  const items = menu.getByRole('menuitem');
  const waitForMenu = async () => {
    await expect(menu).toBeInViewport({ ratio: 1 });
    await items.first().click({ trial: true });
  };
  await file.click({ button: 'right' });
  await waitForMenu();
  const actions = await items.allTextContents();
  await capture('right-click');
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  const bounds = (await file.boundingBox())!;
  const touch = { pointerType: 'touch', pointerId: 1, button: 0, isPrimary: true,
    clientX: bounds.x + 10, clientY: bounds.y + 10 };
  await file.dispatchEvent('pointerdown', touch);
  await waitForMenu();
  await file.dispatchEvent('pointerup', touch);
  await expect(items).toHaveText(actions);
  await capture('long-press');
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
}

type Capture = (state: string) => Promise<unknown>;

async function checkWorkbookPanel(page: Page, file: Locator, mode: string, capture: Capture) {
  const panel = page.locator('section').filter({ has: page.locator('.workbook-preview') }).last();
  const preview = page.frameLocator('.workbook-preview iframe');
  await expect(preview.locator('.title.preview')).toContainText(workbookName, { timeout: 15000 });
  await expect(preview.locator('.xst-tab')).toHaveText(['区域销售', '季度汇总']);
  await expect(preview.locator('.xve-ribbon')).toBeHidden();
  await expect(preview.locator('.xst-add')).toBeHidden();
  await expect(preview.locator('xlsx-editor')).toHaveJSProperty('readOnly', true);
  await expect(file).toBeVisible();
  await capture('preview');
  await preview.locator('.xst-tab').last().click();
  await expect(preview.locator('.xst-active')).toHaveText('季度汇总');
  await capture('summary');
  if (mode === 'web') {
    const download = page.waitForEvent('download');
    await panel.getByRole('button', { name: '下载', exact: true }).click();
    const saved = await download;
    await expect(page.locator('body')).toHaveAttribute('data-download-request',
      JSON.stringify({ threadId: 'resource-thread', path: workbookPath }));
    expect(saved.suggestedFilename()).toBe(workbookName);
    expect(readFileSync(await saved.path())).toEqual(workbook);
  } else {
    await panel.getByRole('button', { name: /文件操作/ }).click();
    await page.getByRole('menuitem', { name: mode === 'local' ? /打开文件/ : /下载到本机/ }).click();
    await expect(page.locator('body')).toHaveAttribute('data-action', /"threadId":"resource-thread"/);
    const result = JSON.parse((await page.locator('body').getAttribute('data-action'))!);
    expect(result).toMatchObject({ target: { path: workbookPath },
      action: { type: mode === 'local' ? 'open' : 'saveAs' } });
  }
  return preview;
}

async function checkOfflineLabels(page: Page) {
  const editor = page.frameLocator('.workbook-page iframe');
  await page.context().setOffline(true);
  try {
    for (const [language, folder, preview] of [
      ['en', 'Recently opened', 'Read-only preview'], ['ja', '最近開いたファイル', '読み取り専用'],
      ['ru', 'Недавно открытые', 'Только чтение'], ['zh', '最近打开', '只读预览'],
    ]) {
      await page.evaluate(language => (window as unknown as { setPreviewLanguage(value: string): void })
        .setPreviewLanguage(language), language);
      await expect(page.getByRole('treeitem', { name: folder })).toBeVisible();
      await expect(editor.locator('.title.preview small')).toHaveText(preview);
      await expect(editor.locator('.title.preview')).toContainText(workbookName);
    }
  } finally { await page.context().setOffline(false); }
}

async function checkRecentWorkbooks(page: Page, capture: Capture) {
  await page.evaluate(() => { location.hash = 'workbooks'; });
  const folder = page.getByRole('treeitem', { name: '最近打开' });
  const recent = page.getByRole('treeitem', { name: workbookName });
  await expect(page.locator('.ant-message-notice')).toHaveCount(0);
  await expect(folder).toHaveAttribute('aria-expanded', 'true');
  await expect(recent).toHaveCount(1);
  const transparent = 'rgba(0, 0, 0, 0)';
  await expect(recent.locator('.notes-row')).toHaveCSS('caret-color', transparent);
  await expect(folder.locator('.notes-clear')).toHaveCSS('caret-color', transparent);
  await capture('recent');
  const search = page.getByRole('searchbox');
  await search.fill('找不到这张表');
  await expect(folder).toHaveCount(0);
  await search.fill('绩效');
  await expect(recent).toHaveCount(1);
  await search.press('ArrowLeft');
  await expect(search).toBeFocused();
  expect(await search.evaluate((input: HTMLInputElement) => input.selectionStart)).toBe(1);
  await expect(search).not.toHaveCSS('caret-color', transparent);
  await capture('search');
  await search.clear();
  await folder.locator('.notes-row').press('ArrowLeft');
  await expect(recent).toHaveCount(0);
  await folder.locator('.notes-row').press('ArrowRight');
  await expect(recent).toBeVisible();
  await checkCitationMenu(page, recent.locator('.notes-row'), state => capture('recent-' + state));
  await recent.locator('.notes-row').click();
  const editor = page.frameLocator('.workbook-page iframe');
  await expect(editor.locator('.xst-tab')).toHaveText(['区域销售', '季度汇总'], { timeout: 15000 });
  await expect(editor.locator('xlsx-editor')).toHaveJSProperty('readOnly', true);
  await capture('reopened');
  await checkOfflineLabels(page);
  await folder.getByRole('button', { name: '清空最近打开' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('原文件会保留');
  await dialog.getByRole('button', { name: '清空最近打开' }).click({ trial: true });
  await expect(dialog).toHaveCSS('transform', 'none');
  await capture('confirm');
  await dialog.getByRole('button', { name: /取\s*消/ }).click();
  await expect(dialog).toBeHidden();
  await expect(recent).toHaveCount(1);
  await expect(editor.locator('xlsx-editor')).toHaveJSProperty('readOnly', true);
  await folder.getByRole('button', { name: '清空最近打开' }).click();
  await dialog.getByRole('button', { name: '清空最近打开' }).click();
  await expect(folder).toHaveCount(0);
  await expect(page.locator('.workbook-page iframe')).toBeHidden();
  await expect(dialog).toBeHidden();
  await capture('cleared');
  return { recent, folder };
}

async function checkEditableCopy(page: Page, recent: Locator, folder: Locator, capture: Capture) {
  await recent.locator('.notes-row').click();
  const editor = page.frameLocator('.workbook-page iframe');
  await editor.getByRole('button', { name: '保存为可编辑副本' }).click();
  const copy = page.getByRole('treeitem', { name: workbookName.replace('.xlsx', '（副本）') });
  await expect(copy).toHaveCount(1);
  await expect(editor.locator('xlsx-editor')).toHaveJSProperty('readOnly', false);
  await expect(editor.locator('.xve-ribbon')).toBeVisible();
  await capture('copy');
  await recent.getByRole('button', { name: '从最近打开中移除' }).click();
  await expect(folder).toHaveCount(0);
  await expect(copy).toBeVisible();
  await page.reload();
  await expect(copy).toBeVisible();
  await expect(folder).toHaveCount(0);
}

test('remote workbook falls back to the binary transfer and reopens without duplicate history', async ({ page }) => {
  await page.route('**/resource/**', route => route.fulfill({
    body: workbook, contentType: 'application/octet-stream',
  }));
  const query = new URLSearchParams({ mode: 'remote', reply, previewUnavailable: '1' });
  await page.goto(`e2e/reply-resources-harness.html?${query}`);
  const file = page.locator('main').getByRole('button').filter({ hasText: workbookName });
  const preview = page.frameLocator('.workbook-preview iframe');
  await file.click();
  await expect(preview.locator('.xst-tab')).toHaveText(['区域销售', '季度汇总'], { timeout: 15000 });
  await expect(page.locator('body')).toHaveAttribute('data-transfers', '0');
  await expect(page.locator('body')).not.toHaveAttribute('data-text-read');
  await preview.locator('.xst-tab').last().click();
  await expect(preview.locator('.xst-active')).toHaveText('季度汇总');
  await file.click();
  await expect(preview.locator('.xst-active')).toHaveText('区域销售', { timeout: 15000 });
  await page.evaluate(() => { location.hash = 'workbooks'; });
  await expect(page.getByRole('treeitem', { name: workbookName })).toHaveCount(1);
});

test('local keeps private workbook previews out of recently opened', async ({ page }) => {
  const query = new URLSearchParams({ mode: 'local', reply });
  await page.addInitScript(() => Object.assign(window, { __TAURI_INTERNALS__: {
    metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
    invoke: async (command: string) => {
      if (command === 'browser_inspector') return { open: false, mobile: false };
      return command === 'codex_gui_browser' ? { tabs: [], entries: [] } : null;
    },
    transformCallback: () => 1, unregisterCallback: () => {},
  }, __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener: () => {} } }));
  await page.route('**/resource/*.xlsx', route => route.fulfill({ body: workbook }));
  await page.route('**/resource/*.md', route => route.fulfill({ body: '# 填写说明' }));
  await page.goto(`e2e/reply-resources-harness.html?${query}`);
  await page.locator('main').getByRole('button').filter({ hasText: '填写说明.md' }).click();
  const browser = page.locator('.website-preview-browser');
  const openLocal = async (name: string) => {
    const address = browser.getByLabel('页面地址', { exact: true });
    await address.fill('file:///C:/project/' + name);
    await address.press('Enter');
    const tab = browser.locator('.browser-tab-selected');
    const preview = tab.frameLocator('.workbook-preview iframe');
    await expect(preview.locator('.xst-tab')).toHaveText(['区域销售', '季度汇总'], { timeout: 15000 });
  };
  await openLocal('public.xlsx');
  await browser.getByRole('button', { name: '浏览器设置' }).click();
  await page.getByRole('button', { name: '新建无痕标签页' }).click();
  await expect(browser.getByRole('button', { name: '无痕模式' })).toBeVisible();
  await openLocal('private.xlsx');
  await page.evaluate(() => { location.hash = 'workbooks'; });
  await expect(page.getByRole('treeitem', { name: 'public.xlsx' })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('treeitem', { name: 'public.xlsx' })).toBeVisible();
  await expect(page.getByRole('treeitem', { name: 'private.xlsx' })).toHaveCount(0);
});

for (const large of [true, false]) test(`invalid workbook does not populate recents, oversized=${large}`, async ({
  page,
}, info) => {
  let reads = 0;
  await page.route('**/resource/**', route => {
    reads++;
    return route.fulfill({ body: large ? workbook : workbook.subarray(0, 32) });
  });
  const query = new URLSearchParams({ mode: 'local', reply });
  if (large) query.set('previewSize', String(50 * 1024 * 1024 + 1));
  await page.goto(`e2e/reply-resources-harness.html?${query}`);
  await page.locator('main').getByRole('button').filter({ hasText: workbookName }).click();
  await expect(page.getByText(large ? /不超过 50 MiB/ : /无法预览此表格/)).toBeVisible({ timeout: 15000 });
  if (large) expect(reads).toBe(1);
  await page.screenshot({ path: info.outputPath(`local-light-14px-citation-${large ? 'large' : 'corrupt'}.png`),
    caret: 'initial', animations: 'disabled' });
  await page.evaluate(() => { location.hash = 'workbooks'; });
  await expect(page.locator('.workbook-page .notes-add')).toBeEnabled();
  await expect(page.getByRole('treeitem', { name: '最近打开' })).toHaveCount(0);
});

for (const mode of ['local', 'remote', 'web']) {
  for (const narrow of [false, true]) {
    const label = `${mode}-${narrow ? 'dark-20px' : 'light-14px'}`;
    const theme = narrow ? 'dark' : 'light';
    previewTest(`${mode} ${theme} opens a cited workbook in the current thread`, async ({ page }, info) => {
      await page.setViewportSize({ width: narrow ? 1024 : 1280, height: 800 });
      if (narrow) await page.addInitScript(() => localStorage.setItem('codex-switch:global-font-size', '20'));
      await page.addInitScript(() => Object.defineProperty(window, 'showSaveFilePicker', { value: undefined }));
      await page.route('**/resource/**', route => route.fulfill({
        contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', body: workbook,
      }));
      await page.route('**/resource/*.md', route => route.fulfill({
        contentType: 'text/markdown;charset=utf-8', body: '# 填写说明\n\n已保留原表结构和格式。',
      }));
      const query = new URLSearchParams({ mode, reply });
      if (narrow) query.set('dark', '1');
      await page.goto(`e2e/reply-resources-harness.html?${query}`);
      const main = page.locator('main');
      const file = main.getByRole('button').filter({ hasText: workbookName });
      await expect(file).toHaveText(workbookName);
      await expect(file).toHaveCSS('font-size', narrow ? '20px' : '14px');
      if (mode === 'web') {
        await expect(page.locator('html')).toHaveAttribute('data-prefers-color-scheme', narrow ? 'dark' : 'light');
      }
      await expect(main).not.toContainText('codex-file-citation');
      await expect(main).not.toContainText('artifact_kind');
      const capture = (state: string) => page.screenshot({
        path: info.outputPath(`${label}-citation-${state}.png`), caret: 'initial', animations: 'disabled',
      });
      await capture('reply');
      if (mode !== 'web') await checkCitationMenu(page, file, capture);
      await main.getByRole('button').filter({ hasText: '填写说明.md' }).click();
      await expect(page.getByRole('heading', { name: '填写说明', exact: true })).toBeVisible();
      await capture('markdown');
      await file.press('Enter');
      const preview = await checkWorkbookPanel(page, file, mode, capture);
      const { recent, folder } = await checkRecentWorkbooks(page, capture);
      await page.evaluate(() => { location.hash = ''; });
      await expect(preview.locator('.xst-active')).toHaveText('季度汇总');
      await file.click();
      await expect(preview.locator('.xst-active')).toHaveText('区域销售', { timeout: 15000 });
      await page.evaluate(() => { location.hash = 'workbooks'; });
      await expect(recent).toHaveCount(1);
      await page.reload();
      await expect(recent).toHaveCount(1);
      await checkEditableCopy(page, recent, folder, capture);
    });
  }

  test(`${mode} light opens a large HTML document and its source`, async ({ page }, info) => {
    const sample = [
      '<!doctype html>', '<meta charset="utf-8">', '<title>课程手册</title>',
      '<style>body{font:16px/1.8 system-ui;color:#243b36;margin:32px}img{width:200px}</style>',
      '<h1>训练课程手册</h1>', '<p>言语训练 · 看图描述</p>', '<img alt="课程配图" src="photo.svg">',
      '<!--', '课程记录 · lesson notes\n'.repeat(130_000), '-->', '<p>手册结束</p>',
    ].join('\n');
    await page.setViewportSize({ width: mode === 'remote' ? 1050 : 1440, height: 900 });
    await page.route('**/resource/**', route => {
      const url = new URL(route.request().url());
      if (url.pathname.endsWith('/photo.svg')) return route.fulfill({
        contentType: 'image/svg+xml', body: previewSamples()['image.svg'],
      });
      const source = url.searchParams.has('__preview_source');
      return route.fulfill({ contentType: source ? 'text/plain;charset=utf-8' : 'text/html;charset=utf-8',
        body: sample });
    });
    await page.goto(`e2e/reply-resources-harness.html?mode=${mode}&largeHtml&pdfLimit=1`);
    await page.locator('main').getByRole('button').filter({ hasText: 'page.html' }).click();
    const browser = page.locator('.website-preview-browser');
    const frame = browser.frameLocator('iframe');
    await expect(frame.getByText('手册结束')).toBeVisible();
    await expect.poll(() => frame.getByAltText('课程配图').evaluate((img: HTMLImageElement) => img.naturalWidth))
      .toBeGreaterThan(0);
    await page.screenshot({ path: info.outputPath(`${mode}-large-html-preview.png`) });
    await browser.getByRole('button', { name: '源码', exact: true }).click();
    if (mode === 'web') await expect(browser.locator('pre code').first()).toContainText('<!doctype html>');
    else {
      await expect(frame.locator('body')).toContainText('<h1>训练课程手册</h1>');
      await expect(frame.locator('h1')).toHaveCount(0);
    }
    await page.screenshot({ path: info.outputPath(`${mode}-large-html-source.png`) });
    await browser.getByRole('button', { name: '预览', exact: true }).click();
    await expect(frame.getByRole('heading', { name: '训练课程手册' })).toBeVisible();
  });

  for (const narrow of [false, true]) {
    const label = `${mode} ${narrow ? 'dark narrow font20' : 'light wide'}`;
    test(`${label} image address and history`, async ({ page }, info) => {
      const capture = (state: string) => page.screenshot({
        path: info.outputPath(`${label.replaceAll(' ', '-')}-${state}.png`),
      });
      await page.setViewportSize({ width: narrow ? 1024 : 1440, height: 900 });
      if (narrow) await page.addInitScript(() => localStorage.setItem('codex-switch:global-font-size', '20'));
      await page.route(/^https:\/\/fonts\.(googleapis|gstatic)\.com\//, route => route.abort());
      await page.route('**/resource/**', route => {
        const url = new URL(route.request().url());
        const name = decodeURIComponent(url.pathname.split('/').at(-1)!);
        const channel = url.searchParams.get('__preview_navigation');
        const body = channel ? html + '<script>'
          + navigation.replace('__PREVIEW_NAVIGATION_CHANNEL__', JSON.stringify(channel)) + '</script>' : html;
        return route.fulfill(name === 'page.html' ? { contentType: 'text/html', body }
          : { contentType: 'image/svg+xml', body: previewSamples()['image.svg'] });
      });
      await page.goto(`e2e/reply-resources-harness.html?mode=${mode}${narrow ? '&dark=1' : ''}`);
      if (mode === 'local') await page.evaluate(policy => {
        const meta = document.createElement('meta'); meta.httpEquiv = 'Content-Security-Policy';
        meta.content = policy; document.head.append(meta);
      }, Object.entries(tauriConfig.app.security.csp).map(([key, value]) => `${key} ${value}`).join('; '));
      await page.locator('main').getByRole('button').filter({ hasText: 'page.html' }).click();
      const browser = page.locator('.website-preview-browser');
      const address = browser.getByLabel('页面地址', { exact: true });
      const frame = browser.frameLocator('iframe');
      await expect(address).toHaveValue(documentUrl);
      await expect(frame.locator('body')).toHaveAttribute('data-isolated', 'yes');
      await frame.getByRole('button', { name: '保留页面状态', exact: true }).click();
      const first = frame.getByRole('img', { name: '第一张截图', exact: true });
      await expect.poll(() => first.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(200);
      await first.scrollIntoViewIfNeeded();
      const scroll = await first.evaluate(() => window.scrollY);
      await first.click();
      await expect(address).toHaveValue(imageUrl);
      const image = browser.locator('.website-file-content:not([hidden])').getByRole('img', { name: imageName });
      await expect.poll(() => image.evaluate((element: HTMLImageElement) => element.naturalWidth)).toBe(200);
      await expect(browser.getByRole('tab')).toHaveCount(1);
      await capture('image');
      await browser.getByRole('button', { name: '后退', exact: true }).click();
      await expect(address).toHaveValue(documentUrl);
      await expect(frame.getByRole('button', { name: '已保留页面状态', exact: true })).toBeVisible();
      expect(await first.evaluate(() => window.scrollY)).toBe(scroll);
      await capture('returned');
      for (let index = 0; index < 2; index++) {
        await browser.getByRole('button', { name: '前进', exact: true }).click();
        await expect(address).toHaveValue(imageUrl);
        await browser.getByRole('button', { name: '后退', exact: true }).click();
        await expect(address).toHaveValue(documentUrl);
      }
      await frame.getByRole('img', { name: '第二张截图', exact: true }).click();
      await expect(address).toHaveValue('file:///C:/project/second.svg');
      await browser.getByRole('button', { name: '前进', exact: true }).click();
      await expect(address).toHaveValue('file:///C:/project/second.svg');
      await browser.getByRole('button', { name: '后退', exact: true }).click();
      await expect(address).toHaveValue(documentUrl);
      await expect(browser.getByRole('tab')).toHaveCount(1);
      expect(await page.evaluate(() => document.body.dataset.escaped)).toBeUndefined();
      expect(page.context().pages()).toHaveLength(1);
    });
  }
}
