import { expect, type Page } from '@playwright/test';

const library = (page: Page) => page.locator('.library-page:visible');

export async function navigationButton(page: Page) {
  const workspace = library(page).locator('.notes-workspace');
  if (await workspace.locator('.workbook-editor').count()) {
    return workspace.frameLocator('.workbook-editor').locator('.title button').first();
  }
  if (await workspace.locator('.map-frame').count()) {
    return workspace.frameLocator('.map-frame iframe').locator('#back');
  }
  return workspace.locator('.notes-heading button').first();
}

export async function closeLibraryFile(page: Page) {
  const current = library(page);
  if (await current.evaluate(node => node.classList.contains('notes-mobile'))) {
    const button = await navigationButton(page);
    await expect(button).toHaveAccessibleName(/^返回(笔记|工作簿|导图|画板)列表$/);
    await button.click();
    return;
  }
  await current.locator('.notes-row[aria-current=true]').click({ button: 'right' });
  const menu = page.locator('.notes-file-menu:visible');
  await menu.getByRole('menuitem', { name: '关闭文件', exact: true }).click();
  await expect(menu).toHaveCount(0);
}
