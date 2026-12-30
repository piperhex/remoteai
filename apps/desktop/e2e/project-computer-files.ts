import { expect, type Locator, type Page } from '@playwright/test';

export async function selectStorefront(dialog: Locator) {
  await dialog.locator('.pe-shortcuts [title="F:/projects"]').click({ timeout: 30_000 });
  await dialog.getByRole('option', { name: /storefront/ }).click({ timeout: 30_000 });
}

type Capture = (name: string) => Promise<unknown>;

export async function checkBrowsingOutsideProject(page: Page, capture: Capture) {
  const back = page.getByRole('button', { name: '返回文件列表' });
  if (await back.isVisible()) await back.click();
  const heading = page.locator('.pf-tree-folder:visible');
  await expect(heading).toHaveAttribute('title', 'F:/projects/storefront');
  await capture('project-folder');
  await heading.click();
  const picker = page.getByRole('dialog', { name: '更换文件夹', exact: true });
  await picker.locator('.pe-drive [title="C:/"]').click();
  await picker.getByRole('option', { name: /docs/ }).click();
  await expect(picker.locator('.pe-footer input')).toHaveValue('C:/docs');
  await capture('choose-folder');
  await picker.getByRole('button', { name: '选择文件夹', exact: true }).click();
  await expect(heading).toHaveAttribute('title', 'C:/docs');
  const guide = page.getByRole('treeitem', { name: 'guide.md' });
  await expect(guide).toHaveAttribute('data-path', 'C:/docs/guide.md');
  await capture('outside-project');
}
