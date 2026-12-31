import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';

type Mode = 'local' | 'remote' | 'web';
type Size = 'wide' | 'enlarged' | 'phone' | 'phoneDark';
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const dialog = (page: Page, name: string) => page.getByRole('dialog', { name, exact: true });
const checkbox = (page: Page, name: string) => page.getByRole('checkbox', { name, exact: true });
const modal = (page: Page) => page.locator('.git-workspace-dialog:visible');

async function open(page: Page, mode: Mode, size: Size, extra = '') {
  const dark = size === 'enlarged' || size === 'phoneDark';
  const phone = size.startsWith('phone');
  await page.setViewportSize({ width: phone ? 390 : dark ? 960 : 1440, height: phone ? 844 : 960 });
  await page.goto('/e2e/workspace-drawer-harness.html?mode=' + mode + '&workflows' + extra
    + (dark ? '&font=20&dark' : '&font=14'));
  if (mode === 'web') {
    await button(page, '打开工具').click();
    await button(page, 'Git').click();
  } else await button(page, '打开 Git').click();
  await expect(button(page, '贮藏与搁置')).toBeVisible();
}

async function shot(page: Page, info: TestInfo, name: string) {
  await expect.poll(() => page.locator('.ant-modal:visible').evaluateAll(items => items.every(item =>
    getComputedStyle(item).opacity === '1' && !item.getAnimations().some(anim => anim.playState === 'running'))))
    .toBeTruthy();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1
    && [...document.querySelectorAll('.git-workspace-dialog .ant-modal-body')].every(el =>
      el.scrollWidth <= el.clientWidth + 1))).toBeTruthy();
  await page.screenshot({ path: info.outputPath(name + '.png'), animations: 'disabled', caret: 'initial' });
}

async function close(page: Page) {
  await modal(page).locator('.ant-modal-close').click();
  await expect(modal(page)).toHaveCount(0);
}

async function fromMenu(page: Page, name: string) {
  await button(page, '更多 Git 操作').click();
  await page.getByRole('menuitem', { name, exact: true }).click();
  await expect(dialog(page, name)).toBeVisible();
}

test.use({ actionTimeout: 10_000, launchOptions: testBrowserLaunchOptions({
  args: ['--blink-settings=caretBrowsingEnabled=true'], ignoreDefaultArgs: ['--hide-scrollbars'],
}) });
for (const mode of ['local', 'remote', 'web'] as const) {
  for (const size of ['wide', 'enlarged', 'phone', 'phoneDark'] as const) {
    if (mode !== 'web' && size.startsWith('phone')) continue;
    const prefix = mode + '-' + size;
    test(prefix + ' saves only selected changes, groups and exports patches', async ({ page }, info) => {
      await open(page, mode, size);
      await checkbox(page, '选择 src/app.ts').check();
      await button(page, '贮藏与搁置').click();
      await dialog(page, '贮藏与搁置').getByRole('textbox').fill('调整导航栏');
      await shot(page, info, prefix + '-saves');
      await dialog(page, '贮藏与搁置').getByRole('button', { name: '贮藏', exact: true }).click();
      await page.locator('.ant-popconfirm:visible .ant-btn-primary').click();
      await expect(modal(page)).toContainText('调整导航栏');
      const write = await page.locator('body').getAttribute('data-git-workspace-write');
      expect(JSON.parse(write!).input.files).toEqual([{ path: 'src/app.ts', version: 'app-v1' }]);
      await modal(page).getByText(/navigation draft/).click();
      await expect(modal(page).locator('.git-extra-diff')).toContainText('ready: true');
      await checkbox(page, 'src/app.ts').check();
      await expect(button(page, '恢复所选文件')).toBeEnabled();
      await shot(page, info, prefix + '-saved-diff');
      await close(page);
      await fromMenu(page, '更改列表');
      await modal(page).getByRole('textbox').fill('导航');
      await button(page, '新建更改列表').click();
      await expect(modal(page)).toContainText('src/app.ts');
      await shot(page, info, prefix + '-groups');
      await button(page, '选中列表中的改动').click();
      await expect(modal(page)).toHaveCount(0);
      await fromMenu(page, '补丁');
      await expect(modal(page).locator('.git-extra-diff')).toContainText('ready: true');
      await shot(page, info, prefix + '-patch');
      await close(page);
      await fromMenu(page, '操作记录');
      await expect(modal(page)).toContainText('git stash');
      await shot(page, info, prefix + '-journal');
    });
    test(prefix + ' compares two task worktrees and protects overlapping local edits', async ({ page }, info) => {
      await open(page, mode, size);
      await button(page, '工作树').click();
      await expect(modal(page)).toContainText('review-b');
      await shot(page, info, prefix + '-trees');
      await modal(page).getByText('比较改动', { exact: true }).click();
      await modal(page).getByRole('combobox', { name: '比较基准' }).press('Enter');
      await page.locator('.ant-select-item-option:visible').filter({ hasText: 'review-b' }).click();
      await expect(checkbox(page, 'README.md')).toBeDisabled();
      await checkbox(page, 'src/app.ts').check();
      await modal(page).locator('.git-extra-name').first().click();
      await expect(modal(page)).toContainText('ready: true');
      await expect(modal(page)).toContainText('预览 · 接收所选改动');
      await expect(modal(page).locator('.git-extra-diff')).toHaveCount(2);
      await shot(page, info, prefix + '-tree-diff');
      await button(page, '接收所选改动').click();
      await page.locator('.ant-popconfirm:visible .ant-btn-primary').click();
      await expect(page.locator('body')).toHaveAttribute('data-git-workspace-write', /"paths":\["src\/app.ts"\]/);
      const action = JSON.parse((await page.locator('body').getAttribute('data-git-workspace-write'))!);
      expect(action.pair).toEqual({ left: 'C:/project.worktrees/review-b', right: 'C:/project.worktrees/review-a' });
      await expect(checkbox(page, 'src/app.ts')).not.toBeChecked();
      await modal(page).getByText('所有工作树', { exact: true }).click();
      await modal(page).getByRole('button', { name: '打开', exact: true }).first().click();
      await expect(button(page, '回到原工作树')).toBeVisible();
      await button(page, '回到原工作树').click();
      await expect(button(page, '回到原工作树')).toHaveCount(0);
    });
    test(prefix + ' PR line comments keep side and SHA and require explicit confirmation', async ({ page }, info) => {
      await open(page, mode, size);
      await button(page, '拉取请求').click();
      await modal(page).getByText(/Improve Git workspace/).click();
      await expect(modal(page)).toContainText('src/app.ts');
      await modal(page).getByText('检查与审查', { exact: true }).click();
      await expect(modal(page)).toContainText('Build');
      await shot(page, info, prefix + '-checks');
      await modal(page).getByText('变更文件', { exact: true }).click();
      await modal(page).getByRole('button', { name: 'src/app.ts', exact: true }).click();
      await modal(page).locator('.git-extra-line[data-kind="-"]').click();
      await modal(page).getByRole('textbox', { name: '填写审查意见' }).fill('请检查这一行');
      await shot(page, info, prefix + '-pr-comment');
      await modal(page).getByRole('button', { name: '提交审查', exact: true }).click();
      await expect(page.locator('body')).not.toHaveAttribute('data-git-workspace-write', /prReview/);
      await page.locator('.ant-popconfirm:visible .ant-btn-primary').click();
      await expect(page.locator('body')).toHaveAttribute('data-git-workspace-write', /prReview/);
      const write = JSON.parse((await page.locator('body').getAttribute('data-git-workspace-write'))!);
      expect(write).toMatchObject({ decision: 'comment', line: { side: 'LEFT', line: 2, path: 'src/app.ts' },
        pr: { number: 42, oid: 'e950cd31'.padEnd(40, '5') } });
    });
  }
}

for (const mode of ['local', 'remote', 'web'] as const) {
  for (const dark of [false, true]) {
    for (const font of [14, 20]) {
      test(mode + ' worktree picker scroll and open ' + font + (dark ? ' dark' : ' light'), async ({ page }, info) => {
        await page.setViewportSize({ width: 1120, height: 820 });
        for (const many of [false, true]) {
          await page.goto('/e2e/workspace-drawer-harness.html?workflows&treePicker&mode=' + mode
            + (many ? '&manyTrees' : '') + (dark ? '&dark' : '') + '&font=' + font);
          await button(page, '工作位置').click();
          const list = page.getByRole('group', { name: '所有工作树' });
          await expect(list).toBeVisible();
          await expect(list).toBeInViewport({ ratio: 1 });
          const thumb = await list.evaluate(el => ({
            overflow: el.scrollHeight > el.clientHeight,
            width: getComputedStyle(el, '::-webkit-scrollbar').width,
            physicalWidth: (el as HTMLElement).offsetWidth - el.clientWidth,
            edge: Math.abs(el.getBoundingClientRect().right
              - el.closest('.ant-popover-inner')!.getBoundingClientRect().right),
            horizontal: el.scrollWidth - el.clientWidth,
          }));
          expect(thumb.overflow).toBe(many);
          expect(thumb.width).toBe('8px');
          expect(thumb.physicalWidth).toBe(many ? 8 : 0);
          expect(thumb.edge).toBeLessThanOrEqual(1);
          expect(thumb.horizontal).toBeLessThan(2);
          await list.hover();
          if (many) await page.mouse.wheel(0, 3600);
          await expect.poll(() => list.evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight)).toBeLessThan(2);
          await shot(page, info, mode + '-' + (dark ? 'dark' : 'light') + '-' + font
            + (many ? '-picker-scroll' : '-picker-fit'));
          const target = many ? 27 : 1;
          await list.getByRole('button').last().click();
          await expect(page.locator('body')).toHaveAttribute('data-worktree', 'C:/project.worktrees/attempt-' + target);
        }
      });
    }
  }

  test(mode + ' import invalidation, ignore rules, and manual shelving', async ({ page }, info) => {
    await open(page, mode, 'wide');
    await fromMenu(page, '补丁');
    const input = modal(page).getByRole('textbox', { name: '粘贴补丁内容' });
    await input.fill('@@ -1 +1 @@\n-a\n+b\n');
    const apply = modal(page).getByRole('button', { name: '应用', exact: true });
    await expect(apply).toBeDisabled();
    await modal(page).getByRole('button', { name: '预览', exact: true }).click();
    await expect(apply).toBeEnabled();
    await shot(page, info, mode + '-wide-import');
    await input.fill('different patch');
    await expect(apply).toBeDisabled();
    await close(page);
    await fromMenu(page, '忽略文件');
    await modal(page).getByRole('radio').first().check();
    await shot(page, info, mode + '-wide-ignore');
    await modal(page).getByRole('button', { name: '忽略文件', exact: true }).click();
    await expect(page.locator('body')).toHaveAttribute('data-git-workspace-write', /"local":true/);
    await close(page);
    const tree = page.getByRole('tree', { name: 'Git 仓库' });
    await tree.hover(); await page.mouse.wheel(0, 2000);
    await checkbox(page, '选择 新文件 [1].txt').check();
    await button(page, '贮藏与搁置').click();
    await modal(page).getByRole('textbox').fill('小改动');
    await checkbox(page, '包括未跟踪文件').uncheck();
    const shelf = modal(page).getByRole('button', { name: '搁置', exact: true });
    await expect(shelf).toBeDisabled();
    await checkbox(page, '包括未跟踪文件').check();
    await shelf.click();
    await page.locator('.ant-popconfirm:visible .ant-btn-primary').click();
    await expect(modal(page)).toContainText('小改动');
    await shot(page, info, mode + '-wide-shelf');
  });
}


for (const mode of ['local','remote','web'] as const) {
  test(mode + ' file menu and touch hold act on this file without replacing an existing selection', async ({ page }, info) => {
    await open(page, mode, 'wide');
    await checkbox(page, '选择 src/app.ts').check();
    const target = button(page, '查看 src/chat/tools.ts');
    await target.click({ button: 'right' });
    const menu = page.locator('.git-file-context-menu:visible');
    await expect(menu).toHaveCSS('opacity', '1');
    const names = await menu.getByRole('menuitem').allTextContents();
    expect(names).toContain('贮藏与搁置');
    await menu.getByRole('menuitem', { name: '贮藏与搁置', exact: true }).click();
    await expect(modal(page)).toContainText('src/chat/tools.ts');
    await expect(modal(page)).not.toContainText('src/app.ts');
    await close(page);
    await expect(checkbox(page, '选择 src/app.ts')).toBeChecked();
    const point = (await target.boundingBox())!;
    await target.dispatchEvent('pointerdown', { pointerType: 'touch', button: 0, isPrimary: true,
      clientX: point.x + 10, clientY: point.y + 16 });
    await expect(menu).toHaveCSS('opacity', '1');
    expect(await menu.getByRole('menuitem').allTextContents()).toEqual(names);
    await target.dispatchEvent('pointerup', { pointerType: 'touch', isPrimary: true, button: 0 });
    await shot(page, info, mode + '-wide-file-actions');
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
    await expect(checkbox(page, '选择 src/app.ts')).toBeChecked();
  });
}
