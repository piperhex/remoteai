import { expect, test, type Page, type TestInfo } from '@playwright/test';

type Mode = 'local' | 'remote' | 'web';
type Viewport = 'default' | 'enlarged' | 'phone';
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const checkbox = (page: Page, name: string) => page.getByRole('checkbox', { name, exact: true });
const review = (page: Page) => page.getByRole('dialog', { name: '查看并选择改动', exact: true });
test.use({ actionTimeout: 10_000 });

async function openGit(page: Page, mode: Mode, size: Viewport) {
  const wide = size === 'default';
  await page.setViewportSize({ width: wide ? 1440 : size === 'phone' ? 390 : 940, height: wide ? 960 : 880 });
  await page.goto('/e2e/workspace-drawer-harness.html?mode=' + mode + '&workflows'
    + (size === 'enlarged' ? '&dark&font=20' : '&font=14'));
  if (mode === 'web') {
    await button(page, '打开工具').click();
    await button(page, 'Git').click();
  } else await button(page, '打开 Git').click();
  await expect(button(page, '仅选已暂存')).toBeVisible();
}

async function shot(page: Page, info: TestInfo, name: string) {
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await expect.poll(() => page.locator('.ant-modal:visible').evaluateAll(items =>
    items.every(element => getComputedStyle(element).opacity === '1'
      && !element.getAnimations().some(animation => animation.playState === 'running')))).toBe(true);
  await page.screenshot({ path: info.outputPath(name + '.png'), animations: 'disabled', caret: 'initial' });
}

async function scrollFiles(page: Page, end: boolean) {
  const tree = page.getByRole('tree', { name: 'Git 仓库' });
  await tree.hover();
  await page.mouse.wheel(0, end ? 2400 : -2400);
  await expect.poll(() => tree.evaluate((node, bottom) => bottom
    ? node.scrollTop + node.clientHeight >= node.scrollHeight - 2 : node.scrollTop < 2, end)).toBe(true);
}

for (const mode of ['local', 'remote', 'web'] as const) {
  for (const size of ['default', 'enlarged', 'phone'] as const) {
    if (size === 'phone' && mode !== 'web') continue;
    test(mode + ' ' + size + ' reviews selected lines before commit', async ({ page }, info) => {
      const prefix = mode + '-' + size;
      await openGit(page, mode, size);
      await button(page, '仅选已暂存').click();
      await expect(checkbox(page, '选择 src/app.ts')).not.toBeChecked();
      await scrollFiles(page, true);
      await expect(checkbox(page, '选择 README.md')).toBeChecked();
      await expect(checkbox(page, '选择 src/theme.css')).toBeChecked();
      await shot(page, info, prefix + '-staging');
      await checkbox(page, '选择 README.md').uncheck();
      await checkbox(page, '选择 src/theme.css').uncheck();
      await scrollFiles(page, false);
      const file = button(page, '查看 src/app.ts');
      await file.click();
      await expect(review(page)).toBeVisible();
      await checkbox(page, '选择第 1 处改动').check();
      await expect(checkbox(page, '选择新增的第 2 行')).toBeChecked();
      await expect(checkbox(page, '选择删除的第 2 行')).toBeChecked();
      await button(page, '下一处改动').click();
      await expect(review(page)).toContainText('2 / 2');
      await button(page, '上一处改动').click();
      if (size === 'phone') {
        await button(page, '统一').click();
        await page.getByRole('menuitem', { name: '并排', exact: true }).click();
      }
      await expect(review(page).locator('.git-diff-pane')).toHaveCount(2);
      await expect(review(page).locator('mark').first()).toBeVisible();
      await shot(page, info, prefix + '-diff');
      await button(page, '将所选行加入提交').click();
      await expect(review(page)).toBeHidden();
      await expect(page.locator('.git-file-name').filter({ hasText: 'app.ts' })).toContainText('已选 2 行');
      await page.getByRole('textbox', { name: '提交说明', exact: true }).fill('fix: update status');
      await button(page, '预览提交').click();
      const preview = page.getByRole('dialog', { name: '预览提交', exact: true });
      await expect(preview).toContainText('ready: true');
      await expect(preview).not.toContainText('console.log');
      await shot(page, info, prefix + '-preview');
      if (size === 'default') {
        await preview.getByRole('button', { name: '项目验证' }).click();
        await expect(preview.getByText('npm run format:check', { exact: true })).toBeVisible();
        await expect(preview.getByText('npm run format', { exact: true })).toBeVisible();
        await preview.getByRole('button', { name: '运行验证' }).first().click();
        expect(await page.locator('body').getAttribute('data-git-check')).toBeNull();
        await button(page, '确认运行验证').click();
        await expect(page.locator('body')).toHaveAttribute('data-git-check', /"revision":"preview-1"/);
        await expect(preview.getByRole('button', { name: '提交 1 个文件' })).toBeDisabled();
        await preview.getByRole('button', { name: '刷新验收结果' }).click();
        await expect(preview.locator('[data-check-status="passed"]')).toContainText('通过');
        await preview.getByText('查看验证记录').click();
        await expect(preview).toContainText('7 tests passed.');
        await shot(page, info, prefix + '-checks');
      }
      await preview.getByRole('button', { name: '提交 1 个文件' }).click();
      await expect(page.locator('body')).toHaveAttribute('data-git-staging-commit', /"action":"commit"/);
      const sent = JSON.parse((await page.locator('body').getAttribute('data-git-staging-commit'))!);
      expect(sent.selection.parts).toEqual([{ path: 'src/app.ts', scope: 'unstaged',
        digest: 'staging-app-v1', lines: [5, 6] }]);
    });
  }

  test(mode + ' edits source, stages by line and restores commit options', async ({ page }, info) => {
    await openGit(page, mode, 'default');
    const file = button(page, '查看 src/app.ts');
    await file.click({ button: 'right' });
    await page.getByRole('menuitem', { name: '查看并选择改动', exact: true }).click();
    await button(page, '保留空白').click();
    await page.getByRole('menuitem', { name: '忽略空白', exact: true }).click();
    await expect(review(page)).toContainText('关闭“忽略空白”后可逐行选择。');
    await button(page, '忽略空白').click();
    await page.getByRole('menuitem', { name: '保留空白', exact: true }).click();
    await button(page, '跳到源码第 2 行').click();
    const editor = review(page).getByRole('textbox', { name: 'src/app.ts' });
    await expect(editor).toHaveValue(/ready: true/);
    await editor.fill('const active = true;');
    await button(page, '保存修改').click();
    await expect(editor).toHaveCount(0);
    await checkbox(page, '选择新增的第 2 行').check();
    await button(page, '暂存所选行').click();
    await expect(review(page)).toBeHidden();
    await expect(page.locator('body')).toHaveAttribute('data-git-staging', /"lines":\[6\]/);
    await file.click();
    await checkbox(page, '选择第 1 处改动').check();
    await button(page, '取消暂存所选行').click();
    await expect(review(page)).toBeHidden();
    await file.click({ button: 'right' });
    await page.getByRole('menuitem', { name: '取消暂存', exact: true }).click();
    await expect(page.locator('body')).toHaveAttribute('data-git-staging', /"action":"unstage"/);
    await button(page, '提交选项').click();
    const options = page.getByRole('dialog', { name: '提交选项' });
    await options.getByRole('checkbox', { name: '修正上一次提交' }).check();
    await checkbox(page, '添加作者声明（Signed-off-by）').check();
    await options.getByRole('button', { name: 'fix: restore session' }).click();
    await shot(page, info, mode + '-default-options');
    await options.getByRole('button', { name: '保存', exact: true }).click();
    await expect(page.getByRole('textbox', { name: '提交说明', exact: true })).toHaveValue('fix: restore session');
    await expect(page.locator('.git-commit-form')).toContainText('这会替换上一次提交');
  });
}

test('long-press and right-click expose identical staging actions', async ({ page }) => {
  await openGit(page, 'web', 'phone');
  await scrollFiles(page, true);
  const file = button(page, '查看 src/theme.css');
  await file.click({ button: 'right' });
  const menu = page.getByRole('menuitem');
  await expect(menu.filter({ hasText: '查看并选择改动' })).toBeVisible();
  const actions = await menu.allTextContents();
  await page.getByRole('textbox', { name: '提交说明', exact: true }).click();
  await expect(menu).toHaveCount(0);
  const box = (await file.boundingBox())!;
  await file.dispatchEvent('pointerdown', { pointerType: 'touch', isPrimary: true, button: 0,
    clientX: box.x + 18, clientY: box.y + 14 });
  await expect(menu).toHaveCount(actions.length);
  expect(await menu.allTextContents()).toEqual(actions);
  await file.dispatchEvent('pointerup', { pointerType: 'touch', isPrimary: true, button: 0 });
});

test.describe('short phone sheets', () => {
  test.use({ isMobile: true, hasTouch: true });
  for (const [width, height] of [[320, 640], [844, 390]]) {
    test('keeps the list and submit controls reachable at ' + width + 'px', async ({ page }, info) => {
      await page.setViewportSize({ width, height });
      await page.goto('/e2e/workspace-drawer-harness.html?mode=web&workflows&dark&font=20');
      await button(page, '打开工具').click();
      await button(page, 'Git').click();
      await button(page, '仅选已暂存').click();
      const tree = page.getByRole('tree', { name: 'Git 仓库' });
      await expect.poll(() => tree.evaluate(element => element.clientHeight)).toBeGreaterThanOrEqual(100);
      await expect(tree).toBeInViewport();
      await shot(page, info, 'web-phone-' + width + '-staging');
      const commit = button(page, '提交并推送');
      await commit.scrollIntoViewIfNeeded();
      await expect(commit).toBeInViewport({ ratio: 1 });
      await shot(page, info, 'web-phone-' + width + '-submit');
    });
  }
});
