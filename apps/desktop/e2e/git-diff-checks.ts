import { expect, type Page } from '@playwright/test';
import { checkInternalGitDrawer } from './git-drawer-checks';

export async function checkGitDiffReview(page: Page, screenshotName: string) {
  await checkInternalGitDrawer(page);
  const git = page.getByRole('dialog', { name: 'Git', exact: true });
  const selected = git.getByRole('checkbox', { name: '选择 src/app.ts', exact: true });
  await selected.check();
  await git.getByRole('textbox', { name: '提交说明' }).fill('保留这条提交说明');
  const file = git.getByRole('button', { name: '查看 src/app.ts', exact: true });
  await file.click();
  const diff = page.getByRole('dialog', { name: '文件更改详情', exact: true });
  await expect(diff).toBeVisible();
  await expect(diff.getByLabel('src/app.ts 的代码差异', { exact: true })).toContainText('new code');
  await expect(diff.locator('.hljs-keyword')).toContainText('new');
  await expect(diff.getByLabel('新增 1 行，删除 1 行', { exact: true })).toHaveCount(1);
  await expect(diff.locator('.git-diff-pane')).toHaveCount(2);
  await diff.getByRole('button', { name: '全屏浏览', exact: true }).click();
  await expect(diff).toHaveClass(/git-diff-full/);
  await page.screenshot({ path: `../../.codex-tmp/${screenshotName}-split.png`,
    animations: 'disabled', caret: 'initial' });
  await diff.getByRole('button', { name: '并排', exact: true }).click();
  await page.getByRole('menuitem', { name: '统一', exact: true }).click();
  await expect(diff.locator('[data-side="unified"]')).toContainText('old code');
  await page.screenshot({ path: `../../.codex-tmp/${screenshotName}-unified.png`,
    animations: 'disabled', caret: 'initial' });
  await diff.getByRole('button', { name: '退出全屏', exact: true }).click();
  await expect(diff).not.toHaveClass(/git-diff-full/);
  await diff.locator('.ant-modal-close').click();
  await expect(diff).toBeHidden();
  await expect(selected).toBeChecked();
  await expect(git.getByRole('textbox', { name: '提交说明' })).toHaveValue('保留这条提交说明');
  await file.click();
  await expect(diff).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(diff).toBeHidden();
  await expect(git).toBeVisible();
  await expect(file).toBeFocused();
  await expect(selected).toBeChecked();
  await checkCommitDiff(page, screenshotName);
}

async function checkCommitDiff(page: Page, screenshotName: string) {
  const git = page.getByRole('dialog', { name: 'Git', exact: true });
  await git.getByRole('tab', { name: '日志', exact: true }).click();
  const rows = git.locator('.git-history-row');
  const loadedCommits = await rows.allTextContents();
  await rows.first().click();
  await expect(git.locator('.git-commit-file')).toHaveCount(4);
  await git.getByRole('button', { name: '查看 src/chat/tools.ts', exact: true }).click();
  const diff = page.getByRole('dialog', { name: '文件更改详情', exact: true });
  await expect(diff).toContainText('committed change');
  await expect(diff).toContainText('e950cd31');
  await expect(diff.locator('.git-diff-pane')).toHaveCount(2);
  await expect(diff).toHaveCSS('opacity', '1');
  await expect(diff).toHaveCSS('transform', 'none');
  await page.screenshot({ path: `../../.codex-tmp/${screenshotName}-log.png`,
    animations: 'disabled', caret: 'initial' });
  await diff.locator('.ant-modal-close').click();
  await expect(diff).toBeHidden();
  await expect(git.locator('.git-commit-file')).toHaveCount(4);
  await git.getByRole('button', { name: '返回提交记录', exact: true }).click();
  // A tall drawer may load another page while opening the commit; keep every previously loaded row.
  await expect(rows).toContainText(loadedCommits);
}
