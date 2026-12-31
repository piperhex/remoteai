import { expect, test, type Page } from '@playwright/test';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';
import { longPress } from './project-browser-touch';
import { explorerRoot, explorerWideName } from './project-explorer-fixture';

test.use({ hasTouch: true, launchOptions: testBrowserLaunchOptions({
  args: ['--enable-caret-browsing', '--blink-settings=caretBrowsingEnabled=true'],
}) });

const heading = (page: Page) => page.locator('.pf-tree-folder:visible');
const picker = (page: Page) => page.getByRole('dialog', { name: '更换文件夹', exact: true });
const location = (page: Page) => picker(page).locator('.pe-footer input');
const notes = (page: Page) => page.getByRole('treeitem', { name: 'notes.txt', exact: true });
const editor = (page: Page) => page.getByRole('textbox', { name: '文件内容', exact: true });
const choose = (page: Page) => picker(page).getByRole('button', { name: '选择文件夹', exact: true }).click();

async function open(page: Page, mode: string, narrow = false) {
  await page.setViewportSize(narrow ? { width: 960, height: 760 } : { width: 1440, height: 900 });
  await page.addInitScript(size => {
    localStorage.setItem('codex-switch.project-browser.auto-save', '0');
    localStorage.setItem('codex-switch:global-font-size', String(size));
  }, narrow ? 20 : 14);
  const query = new URLSearchParams({ mode, cwd: explorerRoot });
  if (!narrow) query.set('dark', '');
  await page.goto('/e2e/project-browser-harness.html?' + query);
  await page.getByRole('button', { name: '文件浏览', exact: true }).click();
  await expect(heading(page)).toHaveAttribute('title', explorerRoot);
  await expect(notes(page)).toHaveAttribute('data-path', explorerRoot + '/notes.txt');
}

async function selectUsers(page: Page, capturePath?: string) {
  await picker(page).locator('.pe-drive [title="C:/"]').click();
  await picker(page).getByRole('option', { name: /Users/ }).click();
  await expect(location(page)).toHaveValue('C:/Users');
  if (capturePath) await page.screenshot({ path: capturePath, animations: 'disabled', caret: 'initial' });
  await choose(page);
  await expect(heading(page)).toHaveText('Users');
}

for (const mode of ['local', 'remote', 'web']) {
  test(`${mode}: change drive without changing the project or losing edits`, async ({ page }, info) => {
    await open(page, mode);
    await expect(heading(page)).toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
    await expect(page.getByRole('searchbox')).not.toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
    await page.screenshot({ path: info.outputPath(mode + '-initial.png'), animations: 'disabled', caret: 'initial' });
    await notes(page).click();
    await editor(page).fill('project draft');
    await page.getByRole('searchbox').fill('notes');
    await heading(page).click();
    await expect(location(page)).toHaveValue(explorerRoot);
    await picker(page).locator('.pe-drive [title="C:/"]').click();
    await picker(page).getByRole('button', { name: '取消', exact: true }).click();
    await expect(page.getByRole('searchbox')).toHaveValue('notes');
    await expect(editor(page)).toHaveText('project draft');
    await heading(page).press('Enter');
    await expect(location(page)).toHaveValue(explorerRoot);
    await selectUsers(page, info.outputPath(mode + '-picker.png'));
    await expect(page.getByRole('searchbox')).toHaveValue('');
    await expect(notes(page)).toHaveAttribute('data-path', 'C:/Users/notes.txt');
    await page.getByRole('searchbox').fill('notes');
    await expect(notes(page).locator('small')).toHaveText('notes.txt');
    await notes(page).click();
    await expect(editor(page)).toContainText('Project notes');
    await editor(page).fill('different folder');
    await editor(page).press('Control+s');
    await expect.poll(() => page.evaluate(() =>
      (window as unknown as { savedFiles: { path: string }[] }).savedFiles.at(-1)?.path)).toBe('C:/Users/notes.txt');
    await page.screenshot({ path: info.outputPath(mode + '-switched.png'), caret: 'initial' });
    await heading(page).click();
    await expect(location(page)).toHaveValue('C:/Users');
    await picker(page).locator('.pe-recent', { hasText: 'zczd-wms-b' }).click();
    await expect(location(page)).toHaveValue(explorerRoot);
    await choose(page);
    await expect(editor(page)).toHaveText('project draft');
    await expect(page.getByRole('tab', { name: 'notes.txt', exact: true }).locator('.pf-dirty-dot')).toBeVisible();
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect(editor(page)).toContainText('Project notes');
  });

  test(`${mode}: minimize keeps the location and closing the tab restores the project`, async ({ page }) => {
    await open(page, mode);
    await heading(page).click();
    await selectUsers(page);
    await notes(page).click();
    await editor(page).fill('unsaved outside the project');
    await page.getByRole('button', { name: '最小化详情抽屉', exact: true }).click();
    const files = page.getByRole('button', { name: '文件浏览', exact: true });
    await files.and(page.locator('button:not([aria-haspopup])')).click();
    await expect(heading(page)).toHaveAttribute('title', 'C:/Users');
    await expect(editor(page)).toHaveText('unsaved outside the project');
    await page.getByRole('button', { name: '关闭文件浏览', exact: true }).click();
    await files.click();
    await expect(heading(page)).toHaveAttribute('title', explorerRoot);
    await expect(notes(page)).toHaveAttribute('data-path', explorerRoot + '/notes.txt');
    await heading(page).click();
    await selectUsers(page);
    await expect(editor(page)).toHaveText('unsaved outside the project');
  });

  test(`${mode}: folder menu gestures, keyboard dismissal and a long folder name`, async ({ page }, info) => {
    await open(page, mode, true);
    const menu = page.getByRole('menu', { name: '文件操作' });
    await heading(page).click({ button: 'right' });
    await expect(menu).toBeVisible();
    const actions = await menu.getByRole('menuitem').allTextContents();
    await page.keyboard.press('Escape');
    await longPress(page, heading(page));
    await expect(menu.getByRole('menuitem')).toHaveText(actions);
    await expect(picker(page)).toHaveCount(0);
    await page.keyboard.press('Escape');
    await heading(page).click();
    await expect(location(page)).toHaveValue(explorerRoot);
    await page.keyboard.press('Escape');
    await expect(picker(page)).toHaveCount(0);
    await expect(heading(page)).toBeFocused();
    await heading(page).click();
    await picker(page).locator('.pe-address-edit').click();
    await picker(page).locator('.pe-address input').fill(explorerWideName);
    await picker(page).locator('.pe-address input').press('Enter');
    await expect(location(page)).toHaveValue(explorerWideName);
    await choose(page);
    await expect(heading(page)).toHaveAttribute('title', explorerWideName);
    const bar = page.locator('.pf-tree-heading:visible');
    expect(await bar.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    await expect(bar.getByRole('button').last()).toBeInViewport();
    await page.screenshot({ path: info.outputPath(mode + '-long-name.png'), animations: 'disabled', caret: 'initial' });
  });
}

test('the built-in picker remains interactive above the fullscreen tree', async ({ page }) => {
  await open(page, 'local');
  await notes(page).click();
  await page.getByRole('button', { name: '全屏浏览', exact: true }).click();
  await page.getByRole('button', { name: '返回文件列表' }).click();
  await heading(page).click();
  await expect(location(page)).toHaveValue(explorerRoot);
  await selectUsers(page);
  await expect(notes(page)).toHaveAttribute('data-path', 'C:/Users/notes.txt');
});

test('phone layouts keep their existing project tree heading', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/e2e/project-browser-harness.html?mode=mobile');
  await page.getByRole('button', { name: '打开工具', exact: true }).click();
  await page.getByRole('button', { name: '文件浏览', exact: true }).click();
  await expect(page.locator('.pf-tree-heading > span')).toHaveText('project');
  await expect(heading(page)).toHaveCount(0);
});
