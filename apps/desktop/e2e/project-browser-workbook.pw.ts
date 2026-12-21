import { test as base, expect, type FrameLocator, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { editorService } from '../../../scripts/project-editor-harness/client.mjs';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';
import { book, cells, edit, formula, frame, select } from './workbooks-support';

const fixture = resolve('e2e/fixtures/regional-sales.xlsx');
const name = '区域销售.xlsx';
const evidence = resolve(process.env.WORKBOOK_SCREENSHOTS || '../../.codex-tmp/workbook-evidence');
const target = resolve('../../.codex-tmp/workbook-harness');
const sheetPart = 'xl/worksheets/sheet1.xml';
const test = base.extend<{ path: string }>({
  path: async ({ page }, use, info) => {
    const cwd = mkdtempSync(info.outputPath('workbook-'));
    const path = resolve(cwd, name);
    copyFileSync(fixture, path);
    const binary = 'debug/project-editor-harness' + (process.platform === 'win32' ? '.exe' : '');
    const service = editorService(resolve(target, binary));
    await page.exposeBinding('projectEditorService', async (_, input) => {
      const reply = await service.request({ ...input, cwd, path });
      return { ...reply.data, path: input.path };
    });
    try { await use(path); } finally { service.close(); }
  },
});

test.use({ launchOptions: testBrowserLaunchOptions({ args: ['--blink-settings=caretBrowsingEnabled=true'] }) });
test.beforeAll(() => {
  execFileSync('cargo', ['build', '--target-dir', target, '--manifest-path',
    '../../scripts/project-editor-harness/Cargo.toml'], { windowsHide: true });
});

async function openFile(page: Page, mode: string) {
  const mobile = mode === 'mobile';
  await page.addInitScript(() => localStorage.setItem('codex-switch.project-browser.auto-save', '0'));
  await page.setViewportSize(mobile ? { width: 390, height: 844 } : { width: 1360, height: 840 });
  await page.goto('/e2e/project-browser-harness.html?editorService&mode=' + mode + (mode === 'remote' ? '&dark' : ''));
  await page.waitForFunction(() => 'setPreviewFiles' in window);
  await page.evaluate(filename => {
    const host = window as unknown as { setPreviewFiles(files: Record<string, string>): void };
    host.setPreviewFiles({ [filename]: '' });
  }, name);
  if (mobile) await page.getByRole('button', { name: '打开工具', exact: true }).click();
  await page.getByRole('button', { name: '文件浏览', exact: true }).click();
  await page.getByRole('treeitem', { name, exact: true }).click();
  await expect(formula(page)).toBeVisible({ timeout: 25_000 });
}

function capture(page: Page, state: string) {
  return page.locator('.project-browser-drawer').screenshot({
    path: resolve(evidence, state + '.png'), caret: 'initial', animations: 'disabled' });
}

function checkPackage(path: string) {
  const entries = unzipSync(readFileSync(path));
  expect(Object.keys(entries)).toContain('xl/charts/chart1.xml');
  const sheet = strFromU8(entries[sheetPart]);
  expect(sheet).toContain('ref="B8:C8"');
  expect(sheet).toMatch(/<c [^>]*r="B2"[^>]*s="[1-9]\d*"[^>]*><v>203<\/v>/);
  expect(sheet).toContain('SUM(B2:C2)');
  expect(strFromU8(entries['xl/workbook.xml'])).toContain('季度汇总');
  expect(strFromU8(entries['xl/styles.xml'])).toMatch(/<fills[^>]+count="[3-9]/);
}

async function reload(page: Page) {
  await page.getByRole('button', { name: '重新加载文件' }).click();
  await expect(page.locator('.pf-status')).toContainText('可编辑');
  await expect(formula(page)).toBeVisible();
}

async function enlarge(page: Page, mode: string) {
  if (mode !== 'mobile') await page.setViewportSize({ width: 870, height: 760 });
  await page.evaluate(() => {
    localStorage.setItem('codex-switch:global-font-size', '18');
    window.dispatchEvent(new Event('codex-switch:gui-appearance-changed'));
  });
  await expect.poll(() => frame(page).locator('html').evaluate(node =>
    Number(getComputedStyle(node).getPropertyValue('--scale')))).toBeCloseTo(18 / 14);
  await select(page, 'D2');
  await expect(formula(page)).toHaveValue('=B2+C2+3');
  await capture(page, mode + '-enlarged');
}

for (const mode of ['local', 'remote', 'web', 'mobile']) test.describe(mode, () => {
  const mobile = mode === 'mobile';
  test.use({ hasTouch: mobile, isMobile: mobile });
  test('opens, edits and saves workbooks with the production file service', async ({ page, path }) => {
    test.setTimeout(100_000);
    await openFile(page, mode);
    const value = formula(page);
    const save = page.getByRole('button', { name: '保存', exact: true });
    const sheet = (text: string) => frame(page).locator('.xst-tab').filter({ hasText: text });
    await expect(frame(page).locator('.xve-ribbon')).toBeVisible();
    await expect(frame(page).locator('.title, .file:visible')).toHaveCount(0);
    await expect.poll(() => cells(page, ['B2', 'D2'])).toEqual([186, 400]);
    await sheet('季度汇总').click();
    await expect(sheet('季度汇总')).toHaveClass(/xst-active/);
    await expect(save).toBeDisabled();
    await capture(page, mode + '-chart');
    await sheet('区域销售').click();
    await select(page, 'B2');
    await value.click();
    await value.press('Control+a');
    await page.keyboard.insertText('203');
    await expect(save).toBeEnabled();
    await expect(save).toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
    await expect(value).not.toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
    await capture(page, mode + '-edit');
    // Save while the formula bar still owns the uncommitted edit.
    if (mobile || mode === 'local') await save.click();
    else await value.press('Control+s');
    await expect(page.locator('.pf-status')).toContainText('已保存');
    await expect.poll(() => cells(page, ['B2', 'D2'])).toEqual([203, 417]);
    checkPackage(path);
    await capture(page, mode + '-saved');
    await reload(page);
    await expect.poll(() => cells(page, ['B2', 'D2'])).toEqual([203, 417]);
    await edit(page, 'D2', '=B2+C2+3');
    await expect.poll(() => cells(page, ['D2'])).toEqual([420]);
    await save.click();
    await expect(page.locator('.pf-status')).toContainText('已保存');
    await reload(page);
    await expect.poll(() => cells(page, ['D2'])).toEqual([420]);
    await enlarge(page, mode);
    await edit(page, 'B2', '220');
    const external = readFileSync(fixture);
    writeFileSync(path, external);
    await save.click();
    await expect(page.locator('.pf-file-panel [role=alert]')).toBeVisible();
    await expect.poll(() => cells(page, ['B2'])).toEqual([220]);
    expect(readFileSync(path).equals(external)).toBe(true);
    if (mode === 'remote') await capture(page, 'remote-conflict');
  });
});

test('keeps protected workbooks read-only and never replaces the original', async ({ page, path }) => {
  const entries = unzipSync(readFileSync(path));
  entries[sheetPart] = strToU8(strFromU8(entries[sheetPart])
    .replace('</sheetData>', '</sheetData><sheetProtection sheet="1"/>'));
  const protectedFile = zipSync(entries);
  writeFileSync(path, protectedFile);
  await openFile(page, 'local');
  await expect(frame(page).locator('.xve-ribbon')).toBeHidden();
  await expect(page.locator('.pf-status')).toContainText('只读');
  await expect(page.getByRole('button', { name: '保存', exact: true })).toBeDisabled();
  await select(page, 'B2');
  await formula(page).press('Control+s');
  await capture(page, 'local-readonly');
  expect(readFileSync(path).equals(protectedFile)).toBe(true);
});

test('keeps formatting and a newly added worksheet after reloading the original file', async ({ page, path }) => {
  await openFile(page, 'web');
  await page.setViewportSize({ width: 1920, height: 960 });
  await page.getByRole('button', { name: '展开详情抽屉' }).click();
  const editor = frame(page);
  const format = () => book(page).evaluate(node => {
    const editor = node as HTMLElement & { getToolbarProps(): Record<string, unknown> };
    const { bold, alignment, numberFormat } = editor.getToolbarProps();
    return { bold, alignment, numberFormat };
  });
  const expected = { bold: true, alignment: 'center', numberFormat: '0%' };
  await edit(page, 'F3', '0.5');
  await select(page, 'F3');
  for (const name of ['加粗', '居中', '百分比样式']) {
    await editor.getByRole('button', { name, exact: true }).first().click();
  }
  await expect.poll(format).toEqual(expected);
  await editor.locator('.xst-add').click();
  await expect(editor.locator('.xst-tab')).toHaveCount(3);
  await edit(page, 'A1', '新增工作表');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.locator('.pf-status')).toContainText('已保存');
  expect(unzipSync(readFileSync(path))['xl/worksheets/sheet3.xml']).toBeTruthy();
  await reload(page);
  await expect(editor.locator('.xst-tab')).toHaveCount(3);
  await expect.poll(() => cells(page, ['A1'])).toEqual(['新增工作表']);
  await editor.locator('.xst-tab').first().click();
  await select(page, 'F3');
  await expect.poll(format).toEqual(expected);
  await expect.poll(() => cells(page, ['F3'])).toEqual([0.5]);
  await capture(page, 'web-format');
});

function selectInPane(pane: FrameLocator, address: string) {
  return pane.locator('xlsx-editor').evaluate((node, ref) => {
    (node as HTMLElement & { select(ref: string): void }).select(ref);
  }, address);
}

test('shares edits across split panes and auto-saves only after committing a cell', async ({ page, path }) => {
  test.setTimeout(100_000);
  await openFile(page, 'local');
  await page.getByRole('button', { name: '展开详情抽屉' }).click();
  await edit(page, 'B2', '203');
  await frame(page).locator('.project-actions button').first().click();
  await expect.poll(() => cells(page, ['B2'])).toEqual([186]);
  await frame(page).locator('.project-actions button').last().click();
  await expect.poll(() => cells(page, ['B2'])).toEqual([203]);
  const save = page.getByRole('button', { name: '保存', exact: true });
  await save.click();
  await expect(page.locator('.pf-status')).toContainText('已保存');
  const baseline = readFileSync(path);
  await page.getByRole('tab', { name, exact: true }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: '向右拆分', exact: true }).click();
  const panes = page.locator('.pf-editor-pane');
  await expect(panes).toHaveCount(2);
  const left = panes.first().frameLocator('.workbook-editor');
  const right = panes.last().frameLocator('.workbook-editor');
  const bar = right.locator('.xfb .xg-field-input');
  await expect(bar).toBeVisible();
  const settings = panes.last().getByRole('button', { name: '文件浏览设置' });
  await settings.click();
  await page.getByLabel('文件自动保存', { exact: true }).selectOption('1000');
  await settings.click();
  await selectInPane(right, 'B2');
  await expect(bar).toHaveValue('203');
  await bar.click();
  await bar.press('Control+a');
  await page.keyboard.insertText('209');
  await expect(panes.last().locator('.pf-status')).toContainText('未保存');
  // Let a complete autosave interval elapse without blurring the live editor.
  await page.waitForTimeout(1300);
  await expect(bar).toBeFocused();
  expect(readFileSync(path).equals(baseline)).toBe(true);
  await bar.press('Enter');
  await expect(panes.first().locator('.pf-status')).toContainText('已保存', { timeout: 10_000 });
  await selectInPane(left, 'B2');
  await expect(left.locator('.xfb .xg-field-input')).toHaveValue('209');
  await capture(page, 'local-split');
  expect(strFromU8(unzipSync(readFileSync(path))[sheetPart])).toContain('<v>209</v>');
});
