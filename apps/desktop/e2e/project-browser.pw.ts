import { test, expect, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';

async function openBrowser(page: Page, mode = 'local') {
  await page.goto(`/e2e/project-browser-harness.html?mode=${mode}`);
  if (mode === 'mobile') await page.getByRole('button', { name: '打开工具', exact: true }).click();
  await page.getByRole('button', { name: '文件浏览', exact: true }).click();
  await expect(page.getByRole('treeitem', { name: 'src', exact: true })).toBeVisible();
}

async function openCode(page: Page) {
  await page.getByRole('treeitem', { name: 'src', exact: true }).click();
  await page.getByRole('treeitem', { name: 'main.ts', exact: true }).click();
  await expect(page.getByRole('textbox', { name: '文件内容', exact: true })).toContainText('export function');
}

for (const mode of ['local', 'remote']) {
  test(`${mode}: tree, syntax, fold, find, edit/save, both resizers and conflict protection`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await openBrowser(page, mode);
    const outer = page.getByRole('separator', { name: '调整详情抽屉宽度' });
    // Wait for the drawer to settle before recording coordinates for the pointer drag.
    await outer.hover();
    const before = Number(await outer.getAttribute('aria-valuenow'));
    const bounds = (await outer.boundingBox())!;
    await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + 180);
    await page.mouse.down(); await page.mouse.move(bounds.x - 90, bounds.y + 180); await page.mouse.up();
    await expect(outer).toHaveAttribute('aria-valuenow', String(before + 95));
    const split = page.getByRole('separator', { name: '调整文件树宽度' });
    const treeWidth = Number(await split.getAttribute('aria-valuenow'));
    await split.focus(); await page.keyboard.press('ArrowRight');
    await expect(split).toHaveAttribute('aria-valuenow', String(treeWidth + 20));
    await openCode(page);
    // Match the real chat ancestor, including when its global styles load after the editor.
    await page.evaluate(() => document.body.classList.add('chat-page'));
    await page.addStyleTag({ content: '.chat-page :focus-visible { outline: 2px solid #14806f; outline-offset: 3px; }' });
    const focusedEditor = page.getByRole('textbox', { name: '文件内容', exact: true });
    await focusedEditor.focus();
    await expect(focusedEditor).toHaveCSS('outline-style', 'none');
    const lineNumber = page.locator('.cm-lineNumbers .cm-gutterElement').filter({ hasText: /^1$/ });
    await lineNumber.click({ position: { x: 2, y: 8 } });
    await expect(page.locator('.cm-foldPlaceholder')).toHaveCount(1);
    await lineNumber.click({ position: { x: 2, y: 8 } });
    await expect(page.locator('.cm-foldPlaceholder')).toHaveCount(0);
    await focusedEditor.focus();
    await page.screenshot({ path: `../../.codex-tmp/project-browser-focus-${mode}.png` });
    await expect(page.locator('.cm-content .ͼb, .cm-content .ͼd, .cm-content span[class]')).not.toHaveCount(0);
    await page.getByRole('button', { name: '全部折叠', exact: true }).click();
    await expect(page.locator('.cm-foldPlaceholder')).toHaveCount(1);
    await page.getByRole('button', { name: '全部展开', exact: true }).click();
    await page.getByRole('button', { name: '查找', exact: true }).click();
    await page.getByPlaceholder('查找', { exact: true }).fill('message');
    await expect(page.locator('.cm-searchMatch')).not.toHaveCount(0);
    await page.keyboard.press('Escape');
    const editor = page.getByRole('textbox', { name: '文件内容', exact: true });
    await editor.fill('export const saved = 42;\n');
    await page.getByRole('button', { name: '保存', exact: true }).click();
    await expect(page.getByText('已保存', { exact: true })).toBeVisible();
    expect(await page.evaluate(() => (window as unknown as { savedFiles: { text: string }[] }).savedFiles[0].text))
      .toBe('export const saved = 42;\n');
    await editor.fill('export const conflict = 1;\n');
    await page.evaluate(() => (window as unknown as { causeConflict: () => void }).causeConflict());
    await page.getByRole('button', { name: '保存', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('其他地方修改');
    await expect(editor).toContainText('conflict');
    await page.getByRole('button', { name: '关闭文件 main.ts', exact: true }).click();
    await expect(page.getByRole('alertdialog')).toBeVisible();
    await page.getByRole('button', { name: '取消', exact: true }).click();
    await expect(editor).toContainText('conflict');
    await page.screenshot({ path: `../../.codex-tmp/project-browser-${mode}.png` });
  });
}

test('mobile tool menu, file navigation, plain text, find, unsaved guard and keyboard-sized viewport', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openBrowser(page, 'mobile');
  await expect(page.getByRole('separator', { name: '调整文件树宽度' })).toBeHidden();
  await page.getByRole('treeitem', { name: 'notes.txt', exact: true }).click();
  await page.getByRole('button', { name: '文件浏览设置' }).click();
  await page.getByLabel('文件自动保存', { exact: true }).selectOption('0');
  await page.getByRole('button', { name: '文件浏览设置' }).click();
  const editor = page.getByRole('textbox', { name: '文件内容', exact: true });
  await expect(editor).toContainText('Project notes');
  await expect(page.getByRole('tree')).toBeHidden();
  await expect(page.locator('.cm-line span[class]')).toHaveCount(0);
  await page.getByRole('button', { name: '全部折叠', exact: true }).click();
  await expect(page.locator('.cm-foldPlaceholder')).not.toHaveCount(0);
  await page.getByRole('button', { name: '全部展开', exact: true }).click();
  await editor.fill('my unsaved notes');
  await page.getByRole('button', { name: '返回文件列表' }).click();
  await page.getByRole('treeitem', { name: 'settings.json', exact: true }).click();
  await expect(page.getByRole('alertdialog')).toBeHidden();
  await page.getByRole('tab', { name: 'notes.txt', exact: true }).click();
  await expect(editor).toContainText('my unsaved notes');
  await page.getByRole('button', { name: '关闭文件 notes.txt', exact: true }).click();
  await page.getByRole('button', { name: '保存并继续' }).click();
  await expect(editor).toContainText('"enabled"');
  await page.setViewportSize({ width: 390, height: 430 });
  await page.getByRole('button', { name: '查找', exact: true }).click();
  await page.getByPlaceholder('查找', { exact: true }).fill('enabled');
  await expect(page.locator('.pf-file-panel:not([hidden]) .cm-searchMatch')).not.toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.screenshot({ path: '../../.codex-tmp/project-browser-mobile.png' });
});

test('large image feedback, archive card and drafts survive viewport changes', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openBrowser(page);
  await page.getByRole('treeitem', { name: 'huge.png', exact: true }).click();
  await expect(page.getByText('此文件超过 64 MB，请下载后查看。', { exact: true })).toBeVisible();
  await page.getByRole('treeitem', { name: 'archive.zip', exact: true }).click();
  await expect(page.getByRole('region', { name: 'archive.zip', exact: true })).toContainText('ZIP');
  await openCode(page);
  const editor = page.getByRole('textbox', { name: '文件内容', exact: true });
  await editor.fill('my draft');
  await page.getByRole('button', { name: '切换连接', exact: true }).click();
  await expect(page.getByRole('button', { name: '保存', exact: true })).toBeDisabled();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(editor).toContainText('my draft');
});

const installer = 'Remote AI_2.4.1_x64_en-US.msi';
const installerBytes = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0, 1, 2, 3]);

async function openInstaller(page: Page, mode: string, narrow = false) {
  await page.setViewportSize(narrow ? { width: 900, height: 760 } : { width: 1440, height: 960 });
  if (narrow) await page.addInitScript(() => localStorage.setItem('codex-switch:global-font-size', '20'));
  if (mode !== 'web') await page.addInitScript(() => {
    Object.assign(window, { isTauri: true, __TAURI_INTERNALS__: {
      transformCallback: () => 1,
      invoke: async (command: string, payload: { request?: { target: { path: string }; action: { type: string } } }) => {
        if (command === 'codex_gui_file_applications') return [{ id: 'vscode', name: 'VS Code', kind: 'editor' }];
        if (command === 'codex_gui_file_action' && payload.request) {
          document.body.dataset.fileAction = JSON.stringify(payload.request);
          return { path: payload.request.target.path, saved: false };
        }
      },
    } });
  });
  const variant = narrow ? '&dark' : '';
  await page.goto(`/e2e/project-browser-harness.html?mode=${mode}${variant}${mode === 'web' ? '&webTools' : ''}`);
  if (mode === 'web') await page.getByRole('button', { name: '打开工具', exact: true }).click();
  const browse = page.getByRole('button', { name: '文件浏览', exact: true });
  await expect(browse).toBeVisible();
  await page.evaluate(files => (window as unknown as { setPreviewFiles: (files: Record<string, string>) => void })
    .setPreviewFiles(files), { [installer]: installerBytes.toString('base64') });
  await browse.click();
  await page.getByRole('treeitem', { name: installer, exact: true }).click();
  const card = page.getByRole('region', { name: installer, exact: true });
  await expect(card).toContainText('MSI');
  expect(await page.evaluate(() => Reflect.get(window, 'previewReads'))).toHaveLength(0);
  return card;
}

test('local installer card opens the selected file and exposes the built-in file menu', async ({ page }, info) => {
  const card = await openInstaller(page, 'local');
  const drawer = page.locator('aside[data-details-panel]');
  const target = { path: `C:/project/${installer}`, threadId: null };
  await drawer.screenshot({ path: info.outputPath('local-installer.png') });
  await card.getByRole('button', { name: '打开', exact: true }).click();
  await expect(page.locator('body')).toHaveAttribute('data-file-action',
    JSON.stringify({ target, action: { type: 'open', application: 'default' } }));
  const more = card.getByRole('button', { name: /文件操作/ });
  await more.click({ button: 'right' });
  const reveal = page.getByRole('menuitem', { name: '在文件管理器中显示' });
  await expect(reveal).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole('menuitem', { name: '在 VS Code 中打开' })).toBeVisible();
  await drawer.screenshot({ path: info.outputPath('local-installer-menu.png'), animations: 'disabled' });
  await reveal.click();
  await expect(page.locator('body')).toHaveAttribute('data-file-action',
    JSON.stringify({ target, action: { type: 'reveal' } }));
  await more.dispatchEvent('pointerdown', { pointerType: 'touch', isPrimary: true, button: 0 });
  await expect(reveal).toBeVisible();
  await more.dispatchEvent('pointerup', { pointerType: 'touch', isPrimary: true, button: 0 });
});

test('local installer card and menu fit a narrow dark window with enlarged text', async ({ page }, info) => {
  const card = await openInstaller(page, 'local', true);
  await expect(card).toBeInViewport({ ratio: 1 });
  const open = card.getByRole('button', { name: '打开', exact: true });
  const more = card.getByRole('button', { name: /文件操作/ });
  expect((await more.boundingBox())?.height).toBe((await open.boundingBox())?.height);
  await more.click();
  await expect(page.getByRole('menuitem', { name: '在文件管理器中显示' })).toBeInViewport({ ratio: 1 });
  await page.locator('aside[data-details-panel]').screenshot({
    path: info.outputPath('local-installer-dark-menu.png'), animations: 'disabled',
  });
});

for (const mode of ['remote', 'web']) {
  test(`${mode} installer card downloads the selected project file`, async ({ page }, info) => {
    const card = await openInstaller(page, mode);
    const download = card.getByRole('button', { name: '下载', exact: true });
    await expect(download).toBeEnabled();
    await expect(card.getByRole('button', { name: '打开', exact: true })).toHaveCount(0);
    await page.locator('aside[data-details-panel]').screenshot({ path: info.outputPath(`${mode}-installer.png`) });
    const saved = page.waitForEvent('download');
    await download.click();
    const file = await saved;
    expect(file.suggestedFilename()).toBe(installer);
    expect(await readFile((await file.path())!)).toEqual(installerBytes);
    await expect(card.getByRole('status')).toHaveText('下载完成。');
    await page.locator('aside[data-details-panel]').screenshot({ path: info.outputPath(`${mode}-installer-saved.png`) });
    await page.getByRole('button', { name: '切换连接', exact: true }).evaluate(button => button.click());
    await expect(download).toBeDisabled();
  });
}
