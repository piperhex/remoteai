import { test as base, expect, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { editorService } from '../../../scripts/project-editor-harness/client.mjs';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';
import { longPress } from './project-browser-touch';
import desktopConfig from '../src-tauri/tauri.conf.json' with { type: 'json' };
import {
  checkDeck, edit, editor, evidence, fixture, name, reader, save, start, swipeSlide, title,
} from './project-presentation-support';

const target = resolve('../../.codex-tmp/presentation-harness');
const legacyName = 'milestones.ppt';
const legacySource = resolve('e2e/fixtures', 'milestones-legacy.ppt');
const test = base.extend<{ path: string }>({
  path: async ({ page }, use, info) => {
    const cwd = mkdtempSync(info.outputPath('deck-'));
    const path = resolve(cwd, name);
    copyFileSync(fixture, path);
    copyFileSync(legacySource, resolve(cwd, legacyName));
    const binary = 'debug/project-editor-harness' + (process.platform === 'win32' ? '.exe' : '');
    const service = editorService(resolve(target, binary));
    await page.exposeBinding('projectEditorService', async (_, input) => {
      const selected = input.path?.endsWith(legacyName) ? resolve(cwd, legacyName) : path;
      const reply = await service.request({ ...input, cwd, path: selected });
      return { ...reply.data, path: input.path };
    });
    try { await use(path); } finally { service.close(); }
  },
});

test.setTimeout(120_000);
test.use({ launchOptions: testBrowserLaunchOptions({ args: ['--blink-settings=caretBrowsingEnabled=true'] }) });
test.beforeAll(() => {
  execFileSync('cargo', ['build', '--locked', '--target-dir', target, '--manifest-path',
    '../../scripts/project-editor-harness/Cargo.toml'], { windowsHide: true });
});

async function open(page: Page, mode: string, legacy = false) {
  const mobile = mode === 'mobile';
  const desktop = mode === 'local' || mode === 'remote';
  await page.setViewportSize(mobile ? { width: 390, height: 844 } : { width: 1360, height: 840 });
  const host = legacy ? 'legacyOffice' : 'editorService';
  await page.goto('/e2e/project-browser-harness.html?' + host + '&mode=' + mode + (mode === 'remote' ? '&dark' : ''));
  await page.waitForFunction(() => 'setPreviewFiles' in window);
  const policy = Object.entries(desktopConfig.app.security.csp).map(([key, value]) => key + ' ' + value).join('; ');
  await page.evaluate(({ data, csp }) => {
    (window as unknown as { setPreviewFiles(files: Record<string, string>): void }).setPreviewFiles(data);
    if (csp) {
      const meta = document.createElement('meta');
      meta.httpEquiv = 'Content-Security-Policy';
      meta.content = csp;
      document.head.append(meta);
    }
  }, { data: { [name]: readFileSync(fixture, 'base64') }, csp: desktop ? policy : '' });
  if (mobile) await page.getByRole('button', { name: '打开工具', exact: true }).click();
  await page.getByRole('button', { name: '文件浏览', exact: true }).click();
  await page.getByRole('treeitem', { name, exact: true }).click();
  await expect(reader(page).getByText('项目进度 / Milestones')).toBeVisible({ timeout: 20_000 });
  await page.getByRole('button', { name: '下一页', exact: true }).click();
  await expect(reader(page).getByText('交付清单 / Review')).toBeVisible();
}

function capture(page: Page, state: string) {
  return page.locator('.project-browser-drawer').screenshot({
    path: resolve(evidence, state + '.png'), caret: 'initial', animations: 'disabled' });
}

async function enlarge(page: Page, mode: string) {
  if (mode !== 'mobile') await page.setViewportSize({ width: 870, height: 760 });
  await page.evaluate(() => {
    localStorage.setItem('codex-switch:global-font-size', '18');
    window.dispatchEvent(new Event('codex-switch:gui-appearance-changed'));
  });
  await expect.poll(() => editor(page).locator('html').evaluate(node =>
    Number(getComputedStyle(node).getPropertyValue('--app-font-scale')))).toBeCloseTo(18 / 14);
  await capture(page, mode + '-enlarged');
}

for (const mode of ['local', 'remote', 'web', 'mobile']) test.describe(mode, () => {
  const mobile = mode === 'mobile';
  test.use({ hasTouch: mobile, isMobile: mobile });
  test('opens slide two, edits, saves and reopens a real project presentation', async ({ page, path }) => {
    const external: string[] = [];
    page.on('request', request => {
      const url = request.url();
      if (/^https?:/.test(url) && new URL(url).hostname !== '127.0.0.1') external.push(url);
    });
    await open(page, mode);
    await capture(page, mode + '-preview');
    await start(page);
    const text = '交付计划 / ' + mode;
    await edit(page, '交付清单', text);
    await expect(page.locator('.pf-status')).toContainText('未保存');
    await expect(save(page)).toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
    await capture(page, mode + '-edit');
    if (mobile || mode === 'local') await save(page).click();
    else await page.keyboard.press('Control+s');
    await expect(page.locator('.pf-status')).toContainText('已保存');
    checkDeck(readFileSync(path), text);
    await capture(page, mode + '-saved');
    await page.getByRole('button', { name: '重新加载文件' }).click();
    await expect(reader(page).getByText('项目进度 / Milestones')).toBeVisible();
    await page.getByRole('button', { name: '下一页', exact: true }).click();
    await expect(reader(page).getByText(text)).toBeVisible();
    await start(page);
    await expect(title(page, text)).toBeVisible();
    await enlarge(page, mode);
    expect(external).toEqual([]);
    if (mode !== 'remote') return;
    const unsaved = '本地修改 / Pending';
    await edit(page, text, unsaved);
    const externalFile = readFileSync(fixture);
    writeFileSync(path, externalFile);
    await save(page).click();
    await expect(page.locator('.pf-file-panel [role=alert]').first()).toBeVisible();
    await expect(title(page, unsaved)).toBeVisible();
    expect(readFileSync(path).equals(externalFile)).toBe(true);
    await capture(page, 'remote-conflict');
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: '另存副本', exact: true }).click();
    checkDeck(readFileSync(await (await download).path()), unsaved);
    expect(readFileSync(path).equals(externalFile)).toBe(true);
  });
});

for (const legacy of [false, true]) test('saves a copy for ' + (legacy ? 'older hosts' : 'protected PPTX'),
  async ({ page, path }) => {
    const entries = unzipSync(readFileSync(path));
    const part = 'ppt/presentation.xml';
    entries[part] = strToU8(strFromU8(entries[part])
      .replace('</p:presentation>', '<p:modifyVerifier/></p:presentation>'));
    const original = Buffer.from(zipSync(entries));
    writeFileSync(path, original);
    await open(page, 'web', legacy);
    await expect(page.locator('.pf-status')).toContainText('只读');
    await start(page);
    await edit(page, '交付清单', '另存副本');
    const download = page.waitForEvent('download');
    await save(page).click();
    const copy = await download;
    expect(copy.suggestedFilename()).toBe(name);
    checkDeck(readFileSync(await copy.path()), '另存副本');
    expect(readFileSync(path).equals(original)).toBe(true);
    await capture(page, legacy ? 'web-legacy' : 'web-protected');
  });

test('opens a binary PPT through the legacy reader and writes only a converted PPTX copy', async ({ page, path }) => {
  await page.goto('/e2e/project-browser-harness.html?mode=local&editorService');
  await page.waitForFunction(() => 'setPreviewFiles' in window);
  const bytes = readFileSync(legacySource);
  await page.evaluate(files => {
    (window as unknown as { setPreviewFiles(files: Record<string, string>): void }).setPreviewFiles(files);
  }, { [legacyName]: bytes.toString('base64') });
  await page.getByRole('button', { name: '文件浏览', exact: true }).click();
  await page.getByRole('treeitem', { name: legacyName, exact: true }).click();
  await expect(save(page)).toBeEnabled({ timeout: 30_000 });
  await expect(save(page)).toContainText('另存为');
  await edit(page, 'Milestones', '已转换 / Converted');
  const download = page.waitForEvent('download');
  await save(page).click();
  const copy = await download;
  expect(copy.suggestedFilename()).toBe('milestones.pptx');
  const parts = unzipSync(readFileSync(await copy.path()));
  expect(strFromU8(parts['ppt/slides/slide1.xml'])).toContain('已转换 / Converted');
  expect(strFromU8(parts['ppt/slides/slide2.xml'])).toContain('Review');
  expect(readFileSync(resolve(dirname(path), legacyName)).equals(bytes)).toBe(true);
  await capture(page, 'local-ppt-copy');
});

test('retains a live draft across a drawer switch and guards reload and close', async ({ page, path }) => {
  await open(page, 'local');
  await start(page);
  const text = '待确认 / Draft';
  await edit(page, '交付清单', text);
  await expect(page.locator('.pf-status')).toContainText('未保存');
  await page.getByRole('button', { name: '关闭文件浏览', exact: true }).click();
  await expect(page.locator('.project-browser-drawer')).toBeHidden();
  await page.getByRole('button', { name: '文件浏览', exact: true }).click();
  await expect(title(page, text)).toBeVisible();
  await page.getByRole('button', { name: '重新加载文件' }).click();
  const confirm = page.getByRole('alertdialog');
  await expect(confirm).toBeVisible();
  await capture(page, 'local-unsaved');
  await confirm.getByRole('button', { name: '取消' }).click();
  await page.getByRole('button', { name: '切换连接' }).click();
  await expect(save(page)).toBeDisabled();
  await expect(page.getByRole('button', { name: '另存副本' })).toBeEnabled();
  await capture(page, 'local-offline');
  await page.getByRole('button', { name: '切换连接' }).click();
  await expect(save(page)).toBeEnabled();
  await expect(title(page, text)).toBeVisible();
  expect(readFileSync(path).equals(readFileSync(fixture))).toBe(true);
  await page.getByRole('button', { name: '关闭文件 ' + name, exact: true }).click();
  await expect(confirm).toBeVisible();
  await confirm.locator('button.pf-save').click();
  await expect(page.getByRole('tab', { name, exact: true })).toHaveCount(0);
  checkDeck(readFileSync(path), text);
});

test('a split pane sees the pending checkpoint and takes over when the editor closes', async ({ page, path }) => {
  await open(page, 'local');
  await page.getByRole('button', { name: '展开详情抽屉' }).click();
  await start(page);
  const text = '分栏预览 / Split';
  await edit(page, '交付清单', text);
  await page.getByRole('tab', { name, exact: true }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: '向右拆分', exact: true }).click();
  const panes = page.locator('.pf-editor-pane');
  await expect(panes).toHaveCount(2);
  await expect(page.locator('.presentation-editor iframe')).toHaveCount(1);
  await expect(page.locator('.office-tools .office-edit')).toBeDisabled();
  await panes.last().getByRole('button', { name: '下一页', exact: true }).click();
  await expect(reader(page).getByText(text)).toBeVisible();
  await capture(page, 'local-split');
  await panes.first().getByRole('button', { name: '关闭文件 ' + name, exact: true }).click();
  await expect(panes).toHaveCount(1);
  await expect(save(page)).toBeEnabled({ timeout: 20_000 });
  await save(page).click();
  await expect(page.locator('.pf-status')).toContainText('已保存');
  checkDeck(readFileSync(path), text);
});

test.describe('mobile file browser', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });
  test('opens the same editable deck from details and both context menu gestures', async ({ page, path }) => {
    await page.goto('/e2e/project-browser-harness.html?mode=mobileFiles&editorService');
    await page.waitForFunction(() => 'setPreviewFiles' in window);
    await page.evaluate(filename => {
      const host = window as unknown as { setPreviewFiles(files: Record<string, string>): void };
      host.setPreviewFiles({ [filename]: '' });
    }, name);
    await page.locator('.files-entry').filter({ hasText: 'project' }).tap();
    const file = page.locator('.files-entry').filter({ hasText: name });
    await file.click({ button: 'right' });
    const menu = page.getByRole('menuitem', { name: '预览', exact: true });
    await expect(menu).toBeVisible();
    const items = await page.getByRole('menuitem').allTextContents();
    await page.locator('.files-dismiss').click();
    await longPress(page, file);
    expect(await page.getByRole('menuitem').allTextContents()).toEqual(items);
    await page.screenshot({ path: resolve(evidence, 'mobile-files-menu.png'), caret: 'initial' });
    await menu.tap();
    await expect(reader(page).getByText('项目进度 / Milestones')).toBeVisible({ timeout: 20_000 });
    await capture(page, 'mobile-files-preview');
    const slides = page.locator('.office-preview iframe');
    const position = page.locator('.office-tools [role=status]');
    await swipeSlide(reader(page).locator('#paper'), 'left');
    await expect(position).toHaveText('2 / 2');
    await expect(reader(page).getByText('交付清单 / Review')).toBeVisible();
    await capture(page, 'mobile-files-swipe-left');
    await page.locator('.pf-fullscreen-toggle:visible').click();
    await swipeSlide(slides, 'right', .75);
    await expect(position).toHaveText('1 / 2');
    await expect(reader(page).getByText('项目进度 / Milestones')).toBeVisible();
    await page.screenshot({ path: resolve(evidence, 'mobile-files-fullscreen-right.png'), caret: 'initial' });
    await swipeSlide(slides, 'left');
    await expect(position).toHaveText('2 / 2');
    await page.locator('.pf-fullscreen-toggle:visible').click();
    await start(page);
    await expect(page.locator('.presentation-navigation span')).toHaveText('2 / 2');
    await edit(page, '交付清单', '文件浏览 / Done');
    await save(page).tap();
    await expect(page.locator('.pf-status')).toContainText('已保存');
    checkDeck(readFileSync(path), '文件浏览 / Done');
    await capture(page, 'mobile-files-saved');
    await page.getByRole('button', { name: '关闭文件浏览器' }).tap();
    await file.tap();
    await page.screenshot({ path: resolve(evidence, 'mobile-files-details.png'), caret: 'initial' });
    await page.getByRole('button', { name: '预览', exact: true }).tap();
    await expect(reader(page).getByText('项目进度 / Milestones')).toBeVisible();
    await page.getByRole('button', { name: '下一页', exact: true }).tap();
    await expect(reader(page).getByText('文件浏览 / Done')).toBeVisible();
  });
});
