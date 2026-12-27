import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';

const modal = (page: Page) => page.locator('.git-workspace-dialog:visible');
const confirm = (page: Page) => page.locator('.ant-popconfirm:visible .ant-btn-primary');
const button = (parent: Page | Locator, name: string) => parent.getByRole('button', { name, exact: true });
const readLast = async (page: Page) =>
  JSON.parse(await page.locator('body').getAttribute('data-git-workspace-write') ?? 'null');
const identity = {
  number: 42, oid: 'e950cd31'.padEnd(40, '5'), url: 'https://example.invalid/team/repo/pull/42',
  base: 'main', baseOid: 'c'.repeat(40),
};

async function open(page: Page, mode: string, size: string) {
  const phone = size === 'phone';
  await page.setViewportSize({ width: phone ? 390 : size === 'narrow' ? 960 : 1440, height: phone ? 844 : 960 });
  await page.goto('/e2e/workspace-drawer-harness.html?mode=' + mode + '&workflows&timelineClean'
    + (size === 'narrow' ? '&font=20&dark' : '&font=14'));
  if (mode === 'web') {
    await button(page, '打开工具').click();
    await button(page, 'Git').click();
  } else await button(page, '打开 Git').click();
  await button(page, '拉取请求').click();
  await expect(modal(page)).toContainText('Improve Git workspace');
}

async function capture(page: Page, info: TestInfo, name: string) {
  await expect.poll(() => modal(page).evaluate(element => getComputedStyle(element).opacity === '1'
    && !element.getAnimations().some(anim => anim.playState === 'running'))).toBeTruthy();
  expect(await modal(page).locator('.ant-modal-body').evaluate(body => body.scrollWidth <= body.clientWidth + 1))
    .toBe(true);
  await page.screenshot({ path: info.outputPath(name + '.png'), caret: 'initial', animations: 'disabled' });
}

test.use({ actionTimeout: 12_000 });
for (const mode of ['local', 'remote', 'web']) {
  for (const size of ['wide', 'narrow', 'phone']) {
    if (mode !== 'web' && size === 'phone') continue;
    test(mode + '-' + size + ' GitHub review binds the target and separates inline drafts', async ({ page }, info) => {
      await open(page, mode, size);
      const screen = modal(page);
      await screen.getByText(/Improve Git workspace/).click();
      await expect(screen).toContainText(identity.url);
      const checked = screen.getByRole('checkbox', { name: '已查看 src/app.ts' });
      await checked.check();
      await screen.getByText('检查与审查', { exact: true }).click();
      await expect(screen).toContainText('Build');
      await screen.getByText('变更文件', { exact: true }).click();
      await expect(checked).toBeChecked();
      await button(screen, 'src/app.ts').click();
      const draft = screen.getByRole('textbox', { name: '填写审查意见' });
      const removed = screen.locator('.git-extra-line[data-kind="-"]');
      const added = screen.locator('.git-extra-line[data-kind="+"]').first();
      await removed.click();
      await draft.fill('Please review the old line');
      await added.click();
      await expect(draft).toHaveValue('');
      await draft.fill('Please review the new line');
      await removed.click();
      await expect(draft).toHaveValue('Please review the old line');
      await capture(page, info, mode + '-' + size + '-inline');
      await button(screen, '提交审查').click();
      expect(await readLast(page)).toBeNull();
      await confirm(page).click();
      await expect(page.locator('body')).toHaveAttribute('data-git-workspace-write', /prReview/);
      expect(await readLast(page)).toMatchObject({ pr: identity, decision: 'comment',
        line: { path: 'src/app.ts', line: 2, side: 'LEFT' }, body: 'Please review the old line' });
      await expect(confirm(page)).toHaveCount(0);
      await expect(draft).toHaveValue('');
      await expect(checked).toBeChecked();
      await screen.getByText('检查与审查', { exact: true }).click();
      await expect(screen).toContainText('Build');
      await screen.getByText('变更文件', { exact: true }).click();
      await button(screen, 'src/app.ts').click();
      await added.click();
      await expect(draft).toHaveValue('Please review the new line');
      await removed.click();
      await expect(draft).toHaveValue('');
      await button(screen, '检出 PR').click();
      await confirm(page).click();
      await expect(page.locator('body')).toHaveAttribute('data-git-workspace-write', /prCheckout/);
      expect(await readLast(page)).toMatchObject({ pr: identity, branch: 'main', head: identity.oid });
      await expect(confirm(page)).toHaveCount(0);
      await button(screen, '合并').click();
      await confirm(page).click();
      await expect(page.locator('body')).toHaveAttribute('data-git-workspace-write', /prMerge/);
      expect(await readLast(page)).toMatchObject({ pr: identity, method: 'merge' });
    });
    test(mode + '-' + size + ' creates a draft against the reviewed upstream name only on confirmation',
      async ({ page }, info) => {
        await open(page, mode, size);
        const screen = modal(page);
        await button(screen, '创建拉取请求').click();
        await expect(screen).toContainText('team/repo:published/topic');
        await screen.getByRole('textbox', { name: '标题' }).fill('Publish reviewed changes');
        await screen.getByRole('textbox', { name: '说明', exact: true }).fill('Selected source branch');
        await capture(page, info, mode + '-' + size + '-create');
        await button(screen, '创建拉取请求').click();
        expect(await readLast(page)).toBeNull();
        await confirm(page).click();
        await expect(page.locator('body')).toHaveAttribute('data-git-workspace-write', /newPr/);
        expect(await readLast(page)).toMatchObject({ draft: true, head: identity.oid, target: {
          branch: 'main', source: 'published/topic', sourceRepo: 'team/repo', base: 'main',
          url: 'https://example.invalid/team/repo',
        } });
      });
  }
}
