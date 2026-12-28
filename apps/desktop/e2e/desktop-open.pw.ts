import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import type { DesktopOpenRequest } from '../src/desktopOpen/transport';
import type { ReplicaChange } from '../../../shared/replicas/model';
import { cloudStorage, editor, enterDiscovery, preferences, startDesktop, startWeb } from './mind-map-support';
import { MapCatalog } from './mind-map-catalog';
import { archiveName, topicName, xmindFixture } from './mind-map-archive';
import { body, Directory, rows, title } from './notes-support';
import { samplePdf } from './preview-samples';
import { cells, ready } from './workbooks-support';

const web = 'http://127.0.0.1:16474/web/';
const shot = (page: Page, name: string) => page.screenshot({
  path: '../../.codex-tmp/desktop-open/' + name + '.png', animations: 'disabled', caret: 'initial',
});

function directory() {
  const files = new Directory();
  return (raw: unknown) => {
    const { operation, id, change } = raw as { operation: string; id: string; change: ReplicaChange };
    return operation === 'list' ? files.list() : files.put(id, change);
  };
}

async function shell(page: Page, signedOut: boolean) {
  page.on('pageerror', error => console.error('Desktop renderer error', error.stack));
  const storage = cloudStorage(new MapCatalog());
  storage.signedOut = signedOut;
  storage.noteDirectory = directory();
  storage.workbookDirectory = directory();
  const queue: DesktopOpenRequest[] = [];
  const bytes = new Map<string, Buffer>();
  const state = { current: false, failed: false, requests: 0, checks: 0,
    reads: [] as string[], previews: new Map<string, string>() };
  let previewId = 0;
  storage.accountHost = (command, args) => {
    if (command === 'browser_inspector') return { open: false, mobile: false };
    if (command === 'browser_downloads') return [];
    if (command === 'codex_gui_browser') return {
      tabs: [], entries: [], supported: false, userAgents: { selected: 'chrome', profiles: [] },
    };
    if (command === 'take_desktop_open') return queue.shift() ?? null;
    if (command === 'codex_gui_open_file_preview') {
      const { target: { path } } = args as { target: { path: string } };
      const kind = /\.pdf$/i.test(path) ? 'pdf' : 'html';
      const sessionId = kind + '-test-' + ++previewId;
      state.previews.set(sessionId, path);
      return { path, name: path.split('/').at(-1), sessionId, kind, text: null,
        size: kind === 'pdf' ? samplePdf().length : 128, url: new URL('/local-preview.' + kind, page.url()).href };
    }
    if (command === 'codex_gui_close_file_preview') {
      state.previews.delete((args as { sessionId: string }).sessionId);
      return null;
    }
    if (command === 'read_desktop_open_file') {
      const { id } = args as { id: string };
      state.reads.push(id);
      const data = bytes.get(id);
      if (!data) throw Error('missing');
      bytes.delete(id);
      return [...data];
    }
    if (command === 'is_default_browser') { state.checks++; return state.current; }
    if (command === 'request_default_browser') {
      state.requests++;
      if (state.failed) throw Error('unavailable');
      return null;
    }
  };
  await startDesktop(page, storage, () => ({}));
  return { state, queue,
    file(name: string, buffer?: Buffer) {
      if (buffer) bytes.set(name, buffer);
      queue.push({ kind: 'document', id: name, name });
    },
    wake: () => page.evaluate(() => { window.dispatchEvent(new CustomEvent('fixture-desktop-open')); }),
  };
}

for (const mode of ['local', 'remote'] as const) {
  test(mode + ' opens Discover documents at startup and on subsequent launches', async ({ page }) => {
    await preferences(page, mode === 'local' ? 14 : 18, mode === 'remote');
    const host = await shell(page, mode === 'local');
    if (mode === 'remote') await enterDiscovery(page, mode);
    host.file('周末出行计划.MD', Buffer.from('# 周末出行计划\n\n明早九点从南门出发，带上相机和雨伞。\n\n- 湖畔散步\n- 美术馆看展'));
    if (mode === 'local') await page.goto('/', { waitUntil: 'domcontentloaded' });
    else await host.wake();
    await expect(body(page)).toContainText('明早九点');
    await expect(title(page)).toHaveValue('周末出行计划');
    await shot(page, mode + '-markdown');
    const file = await xmindFixture();
    host.file(file.name, file.buffer);
    await host.wake();
    const map = editor(page);
    await expect(map.locator('#map-name')).toHaveText(archiveName);
    await expect(map.locator('.me-root .text')).toHaveText(topicName);
    await expect(map.locator('#sheets button')).toHaveText(['概览', '产品路线']);
    await shot(page, mode + '-xmind');
    await map.locator('#export').click();
    const [saved] = await Promise.all([page.waitForEvent('download', { timeout: 15_000 }),
      map.locator('#modal [data-action=exportRmind]').click()]);
    host.file(saved.suggestedFilename(), await readFile(await saved.path()));
    await host.wake();
    await expect(map.locator('#map-name')).toHaveText(archiveName + ' 2');
    await expect(map.locator('.me-root .text')).toHaveText(topicName);
    await shot(page, mode + '-rmind');
    host.file('区域销售.xlsx', await readFile('e2e/fixtures/regional-sales.xlsx'));
    await host.wake();
    await ready(page, '区域销售');
    expect(await cells(page, ['B2'])).toEqual([186]);
    await shot(page, mode + '-xlsx');
    expect(host.state.reads).toEqual(['周末出行计划.MD', file.name, saved.suggestedFilename(), '区域销售.xlsx']);
  });

  test(mode + ' recovers from an unreadable document and opens separate website tabs', async ({ page }) => {
    await preferences(page, 14, false);
    const host = await shell(page, mode === 'local');
    await enterDiscovery(page, mode);
    host.file('missing.md');
    host.file('missing.xlsx');
    const url = 'https://example.test/read.md?q=a%20b&c=%23#chapter';
    host.queue.push({ kind: 'website', url: 'http://example.test/' }, { kind: 'website', url });
    await host.wake();
    const browser = page.locator('.browser-main-page');
    await expect(browser.getByLabel('页面地址', { exact: true })).toHaveValue(url);
    expect(host.state.reads).toEqual(['missing.md', 'missing.xlsx']);
    await expect(page.getByText('无法打开文件，请检查文件是否存在且可读取。')).toHaveCount(1);
    const tabs = page.getByRole('tablist', { name: '浏览器标签页' }).getByRole('tab');
    await expect(tabs).toHaveCount(2);
    await expect(tabs.last()).toHaveAttribute('aria-selected', 'true');
    await tabs.first().click();
    await expect(browser.getByLabel('页面地址', { exact: true })).toHaveValue('http://example.test/');
    await tabs.last().click();
    await expect(browser.getByLabel('页面地址', { exact: true })).toHaveValue(url);
    // The website itself lives in the native child WebView. Capture this host's tabs and URL.
    const address = (await browser.getByLabel('页面地址', { exact: true }).boundingBox())!;
    await page.screenshot({ path: '../../.codex-tmp/desktop-open/' + mode + '-website.png',
      clip: { x: 0, y: 0, width: page.viewportSize()!.width, height: Math.ceil(address.y + address.height + 12) } });
  });

  test(mode + ' keeps a web launch separate from local HTML preview', async ({ page }) => {
    await preferences(page, 14, false);
    const host = await shell(page, mode === 'local');
    await page.route('**/local-preview.html*', route => route.fulfill({ contentType: 'text/html; charset=utf-8',
      body: '<h1>出行清单</h1><p>相机、雨伞、车票</p>' }));
    const url = 'https://example.test/sales.xlsx?q=summer#orders';
    if (mode === 'remote') await enterDiscovery(page, mode);
    host.queue.push({ kind: 'website', url });
    if (mode === 'local') await page.goto('/', { waitUntil: 'domcontentloaded' });
    else await host.wake();
    const browser = page.locator('.browser-main-page');
    await expect(browser.getByLabel('页面地址', { exact: true })).toHaveValue(url);
    host.queue.push({ kind: 'html', url: 'file:///C:/Demo%20Files/%E6%B8%85%E5%8D%95%20%231.HTML' });
    await host.wake();
    await expect(browser.frameLocator('.website-file-content iframe').getByRole('heading')).toHaveText('出行清单');
    await expect(page.getByRole('tablist', { name: '浏览器标签页' }).getByRole('tab')).toHaveCount(2);
    expect(host.state.reads).toEqual([]);
    // Development StrictMode remounts the preview. Only the live session may retain a file.
    await expect.poll(() => [...host.state.previews.values()]).toEqual(['C:/Demo Files/清单 #1.HTML']);
    await shot(page, mode + '-html');
  });
}

const pdfUrl = (name: string) => 'file:///C:/Demo%20Files/' + encodeURIComponent(name);

async function openBrowserPdf(page: Page, host: Awaited<ReturnType<typeof shell>> | undefined,
  name: string, launch: 'startup' | 'wake' | 'next') {
  const browser = page.locator('.browser-main-page');
  const address = browser.getByLabel('页面地址', { exact: true });
  const url = pdfUrl(name);
  if (host) {
    host.queue.push({ kind: 'pdf', url });
    if (launch === 'startup') await page.goto('/', { waitUntil: 'domcontentloaded' });
    else await host.wake();
    await expect.poll(() => [...host.state.previews.values()]).toContain('C:/Demo Files/' + name);
    expect(host.state.reads).toEqual([]);
  } else {
    if (launch === 'next') await page.getByRole('button', { name: '新标签页', exact: true }).click();
    await address.fill(url);
    await address.press('Enter');
    await expect(browser.locator('.pm-browser-feedback strong')).toHaveText(name);
    if (launch !== 'next') await shot(page, 'web-pdf-choose');
    await browser.locator('.pm-browser-feedback input[type=file]').setInputFiles({
      name, mimeType: 'application/pdf', buffer: samplePdf(),
    });
  }
  await expect(address).toHaveValue(url);
  const pdf = browser.locator('.browser-tab-selected .file-pdf-preview');
  await expect(pdf.locator('.file-pdf-pages')).toHaveAccessibleName(name);
  await expect(pdf.locator('.file-pdf-page[data-pdf-page="1"] canvas')).toBeInViewport();
  await expect(page.getByText('请先登录', { exact: true })).toHaveCount(0);
  return pdf;
}

for (const mode of ['local', 'remote', 'web'] as const) {
  test(mode + ' reads a local PDF in the built-in browser', async ({ page }) => {
    const name = '行程 #1 100%20.PDF';
    await preferences(page, mode === 'remote' ? 18 : 14, mode === 'remote');
    const host = mode === 'web' ? undefined : await shell(page, mode === 'local');
    if (host) {
      await page.route('**/local-preview.pdf', route =>
        route.fulfill({ contentType: 'application/pdf', body: samplePdf() }));
      if (mode === 'remote') await enterDiscovery(page, mode);
    } else {
      await startWeb(page);
      await page.goto(web, { waitUntil: 'domcontentloaded' });
      await page.locator('.desktop-sidebar').getByRole('button', { name: '浏览器', exact: true }).click();
      await expect(page.locator('.adm-toast-mask')).toHaveCount(0);
    }
    const pdf = await openBrowserPdf(page, host, name, mode === 'local' ? 'startup' : 'wake');
    await shot(page, mode + '-pdf');
    await pdf.getByRole('button', { name: '下一页', exact: true }).click();
    await expect(pdf.locator('.file-pdf-pages')).toHaveAttribute('data-current-page', '2');
    await expect(pdf.locator('.file-pdf-page[data-pdf-page="2"] canvas')).toBeInViewport();
    await shot(page, mode + '-pdf-page-2');
    const top = await pdf.locator('.file-pdf-pages').evaluate(element => element.scrollTop);
    const second = '车票.pdf';
    await openBrowserPdf(page, host, second, 'next');
    const hidden = page.locator('.pm-browser-page[hidden] .file-pdf-pages');
    await expect(hidden).toHaveAttribute('aria-label', name);
    await expect(hidden.locator('canvas')).toHaveCount(0);
    await page.getByRole('tab', { name, exact: true }).click();
    await expect(pdf.locator('.file-pdf-pages')).toHaveAccessibleName(name);
    await expect(pdf.locator('.file-pdf-pages')).toHaveAttribute('data-current-page', '2');
    await expect(pdf.locator('.file-pdf-page[data-pdf-page="2"] canvas')).toBeInViewport();
    expect(await pdf.locator('.file-pdf-pages').evaluate(element => element.scrollTop)).toBe(top);
    await shot(page, mode + '-pdf-return');
    await page.getByRole('button', { name: '关闭 ' + second, exact: true }).click();
    await page.getByRole('button', { name: '关闭 ' + name, exact: true }).click();
    await expect(pdf).toHaveCount(0);
    if (host) await expect.poll(() => host.state.previews.size).toBe(0);
  });
}

test('a corrupt workbook does not report success or block a batch of Markdown files', async ({ page }) => {
  await preferences(page, 14, false);
  const host = await shell(page, true);
  host.file('损坏.xlsx', Buffer.from([0x50, 0x4b, 3, 4, 0]));
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('.workbook-notice')).toBeVisible();
  await expect(page.getByText('已打开副本，编辑不会改动原文件。')).toHaveCount(0);
  await shot(page, 'local-invalid-workbook');
  host.file('第一份.md', Buffer.from('第一份文件'));
  host.file('第二份.md', Buffer.from('第二份文件'));
  await Promise.all([host.wake(), host.wake()]);
  await expect(body(page)).toContainText('第二份文件');
  await expect(rows(page)).toHaveCount(2);
  await rows(page).filter({ hasText: '第一份' }).click();
  await expect(body(page)).toContainText('第一份文件');
  expect(host.state.reads).toEqual(['损坏.xlsx', '第一份.md', '第二份.md']);
});

for (const mode of ['local', 'remote', 'web'] as const) for (const dark of [false, true]) {
  test(mode + ' system browser preferences ' + (dark ? 'dark enlarged' : 'light default'), async ({ page }) => {
    await preferences(page, dark ? 20 : 14, dark);
    if (dark) await page.setViewportSize({ width: 900, height: 940 });
    const host = mode === 'web' ? undefined : await shell(page, mode === 'local');
    if (!host) await startWeb(page);
    await enterDiscovery(page, mode, web);
    await page.locator(host ? '.app-sidebar' : '.desktop-sidebar')
      .getByRole('button', { name: '浏览器', exact: true }).click();
    const settings = page.locator('.browser-main-page').getByRole('button', { name: '浏览器设置', exact: true });
    const panel = page.locator('.browser-bookmark-settings');
    const list = panel.locator('.browser-settings-list');
    const action = panel.getByRole('button', { name: '设置为默认浏览器' });
    const prefix = mode + (dark ? '-dark-20' : '-light-14');
    await settings.click();
    await expect(panel).toBeVisible();
    await expect(page.locator('.browser-bookmark-settings-popup:visible')).not.toHaveClass(/-appear|-enter/);
    if (!host) {
      await expect(action).toHaveCount(0);
      await expect(page.getByText('请先登录', { exact: true })).toBeHidden();
      await shot(page, prefix + '-settings');
      return;
    }
    await expect(action).toBeEnabled();
    await expect.poll(() => host.state.checks).toBeGreaterThan(0);
    await expect(action).toBeInViewport({ ratio: .99 });
    expect(await list.evaluate(el => el.scrollHeight <= el.clientHeight)).toBeTruthy();
    expect(await list.evaluate((el: HTMLElement) => el.offsetWidth - el.clientWidth)).toBe(0);
    const fontSize = await action.evaluate(el => getComputedStyle(el).fontSize);
    expect(fontSize).toBe(await panel.getByRole('button', { name: '所有书签' })
      .evaluate(el => getComputedStyle(el).fontSize));
    if (dark) expect(parseFloat(fontSize)).toBeGreaterThan(12);
    else expect(fontSize).toBe('12px');
    await shot(page, prefix + '-settings');
    host.state.failed = true;
    await action.click();
    await expect(panel.getByRole('alert')).toContainText('请在系统设置中选择 Remote AI');
    await shot(page, prefix + '-error');
    host.state.failed = false;
    await action.click();
    await expect(panel).toBeHidden();
    expect(host.state.requests).toBe(2);
    const checks = host.state.checks;
    await settings.click();
    await expect(action).toBeEnabled();
    await expect.poll(() => host.state.checks).toBeGreaterThan(checks);
    await settings.click();
    await expect(panel).toBeHidden();
    host.state.current = true;
    await settings.click();
    await expect(panel.getByRole('button', { name: '已是默认浏览器' })).toBeDisabled();
    const popup = page.locator('.browser-bookmark-settings-popup:visible');
    await expect(popup).not.toHaveClass(/-appear|-enter/);
    await expect(popup).toHaveCSS('opacity', '1');
    await expect(popup).toBeInViewport({ ratio: .99 });
    await shot(page, prefix + '-current');
    await page.setViewportSize({ width: 850, height: 364 });
    await expect.poll(() => list.evaluate(el => el.scrollHeight > el.clientHeight)).toBeTruthy();
    await expect(popup).toBeInViewport({ ratio: .99 });
    const bounds = (await popup.boundingBox())!;
    const viewport = (await list.boundingBox())!;
    expect(Math.abs(bounds.x + bounds.width - viewport.x - viewport.width)).toBeLessThanOrEqual(2);
    expect(await list.evaluate(el => {
      const thumb = getComputedStyle(el, '::-webkit-scrollbar-thumb');
      return [getComputedStyle(el, '::-webkit-scrollbar').width, thumb.minHeight, thumb.borderLeftWidth];
    })).toEqual(['8px', '36px', '2px']);
    await list.hover();
    await page.mouse.wheel(0, 900);
    await expect.poll(() => list.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThan(2);
    await expect(panel.getByRole('button', { name: '所有书签' })).toBeInViewport({ ratio: .98 });
    await expect(panel.locator('.browser-settings-footer')).toBeInViewport({ ratio: .98 });
    await shot(page, prefix + '-scrolled');
    await panel.getByRole('button', { name: /默认搜索引擎/ }).click();
    const engines = page.locator('.browser-search-dropdown:visible').getByRole('menu');
    await expect(engines).toBeInViewport({ ratio: .98 });
    await engines.getByRole('menuitem').first().click({ trial: true, timeout: 5000 });
  });
}
