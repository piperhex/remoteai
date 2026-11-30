import { test, expect, type Page } from '@playwright/test';

const row = (page: Page, name: string) => page.getByRole('treeitem', { name, exact: true });

for (const mode of ['local', 'remote', 'web']) {
  for (const narrow of [false, true]) {
    test(`${mode}: refresh retains nested expansion in ${narrow ? 'narrow dark' : 'wide light'} layout`,
      async ({ page }) => {
        await page.setViewportSize(narrow ? { width: 900, height: 760 } : { width: 1440, height: 1000 });
        await page.goto(`/e2e/project-browser-harness.html?mode=${mode}${narrow ? '&dark' : ''}`);
        await page.getByRole('button', { name: '文件浏览', exact: true }).click();
        await row(page, 'src').click();
        await expect(row(page, 'main.ts')).toBeVisible();
        await row(page, 'src').click();
        await row(page, 'nested').click();
        await row(page, '子目录').click();
        await row(page, '测试.py').click();
        await expect(row(page, '测试.py')).toHaveAttribute('aria-selected', 'true');

        // Change the filesystem outside the tree's mutation notifications.
        await page.evaluate(() => (window as unknown as { seedNpmScripts: () => void }).seedNpmScripts());
        await page.getByRole('button', { name: '刷新文件树', exact: true }).click();
        await expect(row(page, 'package.json')).toBeVisible();
        await expect(row(page, 'nested')).toHaveAttribute('aria-expanded', 'true');
        await expect(row(page, '子目录')).toHaveAttribute('aria-expanded', 'true');
        await expect(row(page, '测试.py')).toBeVisible();
        await expect(row(page, '测试.py')).toHaveAttribute('aria-selected', 'true');
        await expect(row(page, 'src')).toHaveAttribute('aria-expanded', 'false');
        await expect(row(page, 'main.ts')).toHaveCount(0);
        await page.screenshot({
          path: `../../.codex-tmp/project-tree-refresh/${mode}-${narrow ? 'narrow-dark' : 'wide-light'}.png`,
          animations: 'disabled',
        });

        await row(page, 'src').click();
        await expect(row(page, 'package.json')).toHaveCount(2);
        await expect(row(page, 'main.ts')).toBeVisible();
      });
  }
}
