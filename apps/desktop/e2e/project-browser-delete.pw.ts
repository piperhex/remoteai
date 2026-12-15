import { test, expect, type Page } from '@playwright/test';
import type { ProjectBrowserRequest } from '../../../shared/project-browser/protocol';
import { longPress } from './project-browser-touch';

async function serveTree(page: Page) {
  let attempts = 0;
  let count = 8;
  let reads = 0;
  await page.exposeFunction('projectTreeService', (request: ProjectBrowserRequest) => {
    const cwd = request.cwd;
    const folder = { name: 'folder', directory: true, path: cwd + '/folder' };
    if (request.operation === 'projectFiles') {
      const expanded = request.directory === folder.path;
      if (expanded) reads++;
      const entries = expanded ? Array.from({ length: count }, (_, index) => ({
        name: 'child-' + index, path: folder.path + '/child-' + index, directory: false,
      })) : [folder];
      const data = { directory: request.directory || cwd, parent: expanded ? cwd : null, entries, truncated: false };
      return { data };
    }
    if (request.operation !== 'projectEntryAction' || request.action !== 'delete' || request.path !== folder.path) {
      throw new Error('Unexpected mutation');
    }
    const reason = ++attempts === 1 ? 'locked' : 'partial';
    if (reason === 'partial') count -= 3;
    const code = 'client.projectBrowser.unableToCompleteTheActionCheckThatTheFileExists';
    return { error: JSON.stringify({ code, params: { reason, removed: 8 - count } }) };
  });
  return () => ({ attempts, reads });
}

for (const mode of ['local', 'remote', 'web', 'mobile']) {
  test.describe(mode + ' delete errors', () => {
    const phone = mode === 'mobile';
    test.use({ hasTouch: phone, viewport: phone ? { width: 390, height: 844 } : { width: 1360, height: 840 } });
    test('refreshes expanded folders after delete failures without retrying', async ({ page }, info) => {
      const stats = await serveTree(page);
      await page.goto('/e2e/project-browser-harness.html?treeService&mode=' + mode);
      if (phone) await page.getByRole('button', { name: '打开工具', exact: true }).click();
      await page.getByRole('button', { name: '文件浏览', exact: true }).click();
      const folder = page.getByRole('treeitem', { name: 'folder', exact: true });
      const children = page.getByRole('treeitem', { name: /^child-/ });
      await folder.click();
      await expect(children).toHaveCount(8);
      for (const remaining of [8, 5]) {
        const before = stats();
        if (phone) await longPress(page, folder);
        else await folder.click({ button: 'right' });
        await page.getByRole('menuitem', { name: '删除', exact: true }).click();
        const dialog = page.getByRole('alertdialog', { name: '删除', exact: true });
        await dialog.getByRole('button', { name: '确认删除', exact: true }).click();
        const alert = dialog.getByRole('alert');
        await expect(alert).toContainText(remaining === 8 ? '已锁定' : '已删除 3 项');
        await expect(alert).not.toHaveText(/client\.|[{}]/);
        await expect(children).toHaveCount(remaining);
        await expect(folder).toHaveAttribute('aria-expanded', 'true');
        expect(stats().reads).toBeGreaterThan(before.reads);
        expect(stats().attempts).toBe(before.attempts + 1);
        const path = info.outputPath(mode + '-remaining-' + remaining + '.png');
        await page.screenshot({ path, animations: 'disabled' });
        await dialog.getByRole('button', { name: '取消', exact: true }).click();
        await expect(children).toHaveCount(remaining);
      }
    });
  });
}
