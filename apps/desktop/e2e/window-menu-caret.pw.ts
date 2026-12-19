import { expect, test } from '@playwright/test';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';

test.use({ launchOptions: testBrowserLaunchOptions({ args: ['--blink-settings=caretBrowsingEnabled=true'] }) });

test('window menus suppress text carets at every level and keep search editable', async ({ page }, info) => {
  await page.addInitScript(() => {
    localStorage.setItem('codex-switch:language', 'zh');
    localStorage.setItem('codex-switch:sidebar-collapsed', 'true');
  });
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.locator('.app-sidebar').getByRole('button', { name: '发现', exact: true }).click();
  const bar = page.locator('.window-menu-bar');
  const view = bar.getByRole('button', { name: '视图', exact: true });
  await view.press('Enter');
  const shortcuts = page.getByRole('menuitem', { name: '侧栏快捷入口' });
  await shortcuts.hover();
  const shortcut = page.getByRole('menuitemcheckbox', { name: '会话管理', exact: true });
  await expect(shortcut).toBeVisible();
  for (const item of [view, shortcuts, shortcut]) {
    await expect(item).toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
    await expect(item).toHaveCSS('user-select', 'none');
    await expect(item).not.toHaveCSS('cursor', 'text');
  }
  await page.screenshot({ path: info.outputPath('view-shortcuts.png'), animations: 'disabled', caret: 'initial' });
  await shortcut.click();
  await expect(shortcut).toBeChecked();
  await page.keyboard.press('Escape');
  await expect(shortcuts).toBeHidden();
  await bar.getByRole('button', { name: /搜索/ }).click();
  const search = page.getByRole('dialog').getByRole('textbox');
  await expect(search).toBeFocused();
  await expect(search).not.toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
  await search.pressSequentially('SSH');
  await expect(search).toHaveValue('SSH');
});
