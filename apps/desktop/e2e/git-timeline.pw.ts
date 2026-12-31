import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';

type Mode = 'local' | 'remote' | 'web';
type Layout = 'default' | 'enlarged' | 'phone';
const button = (page: Page | Locator, name: string) => page.getByRole('button', { name, exact: true });
const action = (page: Page, name: string) => page.getByRole('menuitem', { name, exact: true });
const dialog = (page: Page, name: string) => page.getByRole('dialog', { name, exact: true });

test.use({ actionTimeout: 12_000, launchOptions: testBrowserLaunchOptions({
  args: ['--blink-settings=caretBrowsingEnabled=true'], ignoreDefaultArgs: ['--hide-scrollbars'],
}) });
test.setTimeout(90_000);

async function open(page: Page, mode: Mode, layout: Layout, scenario: string) {
  await page.addInitScript(() => localStorage.setItem('codex-switch.project-browser.auto-save', '0'));
  await page.setViewportSize({ width: layout === 'default' ? 1440 : layout === 'phone' ? 390 : 940, height: 900 });
  await page.goto('/e2e/workspace-drawer-harness.html?mode=' + mode + '&workflows&' + scenario
    + (layout === 'enlarged' ? '&font=20&dark' : '&font=14'));
  if (scenario === 'editor') {
    await button(page, '文件浏览').click();
    return;
  }
  if (mode === 'web') {
    await button(page, '打开工具').click();
    await button(page, 'Git').click();
  } else await button(page, '打开 Git').click();
  if (scenario === 'timelineClean') await page.getByRole('tab', { name: '日志', exact: true }).click();
}

async function shot(page: Page, info: TestInfo, name: string) {
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await expect.poll(() => page.locator('.ant-modal:visible,.ant-dropdown:visible').evaluateAll(items =>
    items.every(element => getComputedStyle(element).opacity === '1'
      && !element.getAnimations().some(animation => animation.playState === 'running')))).toBe(true);
  await page.screenshot({ path: info.outputPath(name + '.png'), animations: 'disabled', caret: 'initial' });
}

async function hold(target: Locator) {
  await expect(target.page().getByRole('menu')).toHaveCount(0);
  const box = (await target.boundingBox())!;
  await target.dispatchEvent('pointerdown', { pointerType: 'touch', button: 0, isPrimary: true,
    clientX: box.x + 12, clientY: box.y + box.height / 2 });
  await expect(target.page().getByRole('menu').first()).toBeVisible();
  await target.dispatchEvent('pointerup', { pointerType: 'touch', button: 0, isPrimary: true });
}

async function swipeMenuToEnd(page: Page, menu: Locator) {
  const rect = (await menu.boundingBox())!;
  const session = await page.context().newCDPSession(page);
  try {
    const point = { x: rect.x + rect.width / 2, y: rect.y + rect.height - 32 };
    await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
    for (const distance of [28, 96, 160, 260]) {
      await session.send('Input.dispatchTouchEvent', { type: 'touchMove',
        touchPoints: [{ ...point, y: point.y - distance }] });
    }
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  } finally { await session.detach(); }
  await expect.poll(() => menu.evaluate(el => el.scrollTop + el.clientHeight >= el.scrollHeight - 1)).toBe(true);
}

async function historyFlow(page: Page, info: TestInfo, label: string) {
  const rows = page.locator('.git-history-row');
  await expect(rows.first()).toContainText('合并工具面板');
  await button(page, '筛选提交').click();
  const filters = dialog(page, '筛选提交');
  await filters.getByRole('textbox', { name: '作者或邮箱' }).fill('Alice');
  await filters.getByRole('textbox', { name: '文件或文件夹路径' }).fill('notes.txt');
  await shot(page, info, label + '-filters');
  await button(filters, '应用筛选').click();
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText('修复项目搜索');
  await rows.first().click();
  const details = page.getByRole('region', { name: '提交详情' });
  await expect(details).toContainText('更新搜索结果和历史记录。');
  await expect(details).toContainText('origin/main');
  await expect(button(page, '提交详情')).toHaveCount(0);
  await expect(dialog(page, '提交详情')).toHaveCount(0);
  await expect(details.getByText('修复项目搜索')).toBeInViewport();
  await shot(page, info, label + '-details');
  await button(page, '返回提交记录').click();
  await expect(rows).toHaveCount(1);
  await button(page, '清除筛选').click();
  await button(page, '定位提交').click();
  const jump = dialog(page, '定位提交');
  await jump.getByRole('textbox').fill('bbbbbb');
  await button(jump, '定位提交').click();
  await expect(rows).toHaveCount(1);
  await button(page, '清除筛选').click();
  await rows.first().click({ button: 'right' });
  await expect(action(page, '设为比较起点')).toBeVisible();
  await expect(page.locator('.git-commit-context-menu:visible')).toHaveCSS('opacity', '1');
  await expect.poll(() => action(page, '设为比较起点').evaluate(button => {
    const bounds = button.getBoundingClientRect();
    return button.contains(document.elementFromPoint(bounds.x + 10, bounds.y + 8));
  })).toBe(true);
  await shot(page, info, label + '-menu');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toHaveCount(0);
  await expect(rows.first()).toBeVisible();
  await rows.first().click({ button: 'right' });
  await action(page, '设为比较起点').click();
  await expect(button(page, '取消比较')).toBeVisible();
  await hold(rows.nth(1));
  await action(page, '与 e950cd31 比较').click();
  const compare = dialog(page, '比较版本');
  await expect(compare).toContainText('Project notes');
  await button(compare, '并排').click();
  await expect(compare.getByText('修改前', { exact: true })).toBeVisible();
  await expect(compare.getByText('修改后', { exact: true })).toBeInViewport();
  await expect(compare.getByText('Project notes', { exact: true })).toBeInViewport();
  await shot(page, info, label + '-compare');
  await compare.locator('.ant-modal-close').click();
  await rows.nth(1).click({ button: 'right' });
  await action(page, '从此处交互式变基').click();
  const rebase = dialog(page, '从此处交互式变基');
  await rebase.getByRole('combobox').nth(1).selectOption('fixup');
  await shot(page, info, label + '-rebase');
  await button(rebase, '上移 72c48df0').click();
  await expect(rebase.getByRole('alert')).toBeVisible();
  await button(rebase, '下移 72c48df0').click();
  await button(rebase, '从此处交互式变基').click();
  await expect(rebase).toBeHidden();
  await expect(page.locator('body')).toHaveAttribute('data-git-timeline', /"mode":"rebase"/);
  await expect(page.locator('.gt-backup')).toContainText('e950cd31');
}

async function conflictFlow(page: Page, info: TestInfo, label: string) {
  const controls = dialog(page, '管理冲突');
  const manage = page.locator('.git-conflict-banner').getByRole('button', { name: '管理冲突' });
  await page.locator('.git-conflict-banner').getByRole('button', { name: '解决冲突' }).click();
  await expect(controls).toContainText('assets/logo.png');
  await expect(page.locator('.git-error')).toHaveCount(0);
  await expect(controls.locator('.gt-side')).toHaveCount(2);
  await shot(page, info, label + '-binary');
  await controls.getByRole('button', { name: /采用完整右侧版本/ }).click();
  await button(controls, '采用完整右侧版本').click();
  await expect(controls).toBeHidden();
  await expect(page.locator('body')).toHaveAttribute('data-git-timeline', /"side":"theirs"/);
  await manage.click();
  await button(controls, 'assets/logo.png').click();
  await button(controls, '重新处理冲突').click();
  await button(controls, '重新处理冲突').click();
  await expect(controls).toBeHidden();
  await expect(page.locator('body')).toHaveAttribute('data-git-timeline', /"action":"reopen"/);
  await manage.click();
  await button(controls, '中止操作').click();
  await expect(controls).toContainText('assets/logo.png');
  await shot(page, info, label + '-abort');
  await controls.getByRole('button', { name: /^取\s*消$/ }).click();
  await button(controls, '跳过此提交').click();
  await button(controls, '跳过此提交').click();
  await expect(controls).toBeHidden();
  await expect(page.locator('body')).toHaveAttribute('data-git-timeline', /"mode":"skip"/);
}

async function historyActions(page: Page, info: TestInfo, label: string) {
  const rows = page.locator('.git-history-row');
  await rows.nth(1).press('Control+f');
  const query = page.getByRole('textbox', { name: '搜索提交', exact: true });
  await expect(query).toBeFocused();
  await expect(query).not.toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
  await expect(rows.first()).toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
  await query.fill('项目搜索');
  await query.press('Enter');
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText('修复项目搜索');
  await shot(page, info, label + '-results');
  await button(page, '清除筛选').click();
  await rows.nth(1).press('F2');
  const reword = dialog(page, '修改提交说明');
  const message = reword.getByRole('textbox', { name: '完整提交说明' });
  await expect(message).toHaveValue(/增加 Git 工具/);
  await message.fill('完善项目搜索');
  await shot(page, info, label + '-reword');
  await button(reword, '修改提交说明').click();
  await expect(reword).toBeHidden();
  await expect(page.locator('body')).toHaveAttribute('data-git-timeline', /"message":"完善项目搜索"/);
  for (const [row, name, mode] of [[1, '拣选提交', 'cherryPick'], [0, '还原提交', 'revert'],
    [0, '撤销最新提交', 'undo']] as const) {
    await rows.nth(row).click({ button: 'right' });
    await action(page, name).click();
    const confirmation = dialog(page, name);
    if (mode === 'revert') await confirmation.getByRole('combobox').selectOption('2');
    await shot(page, info, label + '-' + mode);
    await button(confirmation, name).click();
    await expect(confirmation).toBeHidden();
    await expect(page.locator('body')).toHaveAttribute('data-git-timeline', new RegExp('"mode":"' + mode + '"'));
  }
  await expect(page.locator('body')).toHaveAttribute('data-git-timeline', /"mainline":2/);
}

async function editorFlow(page: Page, info: TestInfo, label: string) {
  const file = page.getByRole('treeitem', { name: 'notes.txt', exact: true });
  await file.click({ button: 'right' });
  await action(page, '文件历史').click();
  const history = dialog(page, '文件历史');
  await expect(history).toContainText('更新项目说明');
  await button(history, '关闭').click();
  await file.click();
  const editor = page.getByRole('tabpanel', { name: 'notes.txt', exact: true });
  await button(editor, '显示 Git Blame').click();
  const annotation = editor.locator('.pf-blame-label').first();
  await hold(annotation);
  await expect(action(page, '查看提交 11111111')).toBeVisible();
  await page.keyboard.press('Escape');
  await annotation.click();
  await expect(history.locator('pre')).toContainText('Project notes');
  await button(history, '查看上一版本').click();
  await expect(history.locator('pre')).toHaveText('old note');
  await shot(page, info, label + '-blame');
  await button(history, '关闭').click();
  const text = editor.locator('.cm-content');
  await text.click();
  await page.keyboard.press('Control+Home');
  await page.keyboard.press('Shift+End');
  await button(editor, '所选行的历史').click();
  const lines = dialog(page, '所选行的历史');
  await expect(lines).toContainText('第 1 至 1 行');
  await expect(lines).toContainText('更新项目说明');
  await shot(page, info, label + '-selection');
  await button(lines, '关闭').click();
  await button(editor, '显示行改动').click();
  await expect(editor.locator('.pf-previous-code')).toHaveText('Earlier notes');
  await editor.locator('.pf-change-marker').first().click();
  await shot(page, info, label + '-line-changes');
  await button(editor, '回退这处改动').click();
  await expect(text).toContainText('Earlier notes');
  await button(editor, '撤销').click();
  await expect(text).toContainText('Project notes');
}

test.describe('phone menu', () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 740 } });
  for (const size of [14, 20]) {
    test('keeps offline filters and all history menu items reachable at font ' + size, async ({ page }, info) => {
      await page.goto('/e2e/workspace-drawer-harness.html?mode=web&workflows&timelineClean&font=' + size
        + (size === 20 ? '&dark' : ''));
      await button(page, '打开工具').tap();
      await button(page, 'Git').tap();
      await page.getByRole('tab', { name: '日志' }).tap();
      await button(page, '筛选提交').tap();
      await expect(dialog(page, '筛选提交')).toBeVisible();
      await page.context().setOffline(true);
      for (const [code, label] of [['en', 'Filter commits'], ['ja', 'コミットを絞り込む'],
        ['ru', 'Фильтры коммитов'], ['zh', '筛选提交']]) {
        await page.evaluate(value => {
          const key = 'codex-switch.web.language.v1';
          localStorage.setItem(key, value);
          window.dispatchEvent(new StorageEvent('storage', { key, newValue: value }));
        }, code);
        const filters = dialog(page, label);
        await expect(filters).toBeVisible();
        expect(await filters.locator('.ant-modal-body').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
        if (code === 'ru') await shot(page, info, 'web-phone-font' + size + '-filters-ru');
      }
      await dialog(page, '筛选提交').locator('.ant-modal-close').tap();
      await hold(page.locator('.git-history-row').nth(1));
      const menu = page.locator('.git-commit-context-menu:visible .ant-dropdown-menu');
      await expect(page.locator('.git-commit-context-menu:visible')).toHaveCSS('opacity', '1');
      await expect.poll(() => menu.evaluate(el => {
        const rect = el.getBoundingClientRect();
        return rect.y >= 0 && rect.x >= 0 && rect.bottom <= innerHeight && rect.right <= innerWidth;
      })).toBe(true);
      await expect(menu.getByRole('menuitem').first()).toBeInViewport();
      await expect(menu.getByRole('menuitem').first()).toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
      const bar = await menu.evaluate(el => ({
        width: el.offsetWidth - el.clientWidth,
        inset: getComputedStyle(el, '::-webkit-scrollbar-thumb').borderLeftWidth,
        buttons: getComputedStyle(el, '::-webkit-scrollbar-button').display,
        color: getComputedStyle(el).scrollbarColor,
        edge: Math.round(el.closest('.git-commit-context-menu')!.getBoundingClientRect().right
          - el.getBoundingClientRect().right),
      }));
      expect(bar).toEqual({ width: 8, inset: '2px', buttons: 'none', color: 'auto', edge: 0 });
      await swipeMenuToEnd(page, menu);
      await expect(menu.getByRole('menuitem').last()).toBeInViewport();
      await shot(page, info, 'web-phone-font' + size + '-menu-end');
    });
  }
});

for (const mode of ['local', 'remote', 'web'] as const) {
  test(mode + ' creates branches and tags on the selected repository revision', async ({ page }, info) => {
    const child = 'C:/project/packages/shared';
    const selected = '72c48df0'.padEnd(40, '4');
    await open(page, mode, 'default', 'submodules');
    await page.getByRole('tab', { name: '日志', exact: true }).click();
    await page.getByRole('combobox', { name: 'Git 仓库' }).selectOption(child);
    const row = page.locator('.git-history-row').nth(1);
    await expect(row).toContainText('packages/shared');
    for (const [command, label, submit, name, expected] of [
      ['从此提交新建分支', '分支名称', '新建分支', 'feature/review', 'createBranch'],
      ['在此提交创建标签', '标签名称', '新建标签', 'v1.1.0', 'createTag'],
    ]) {
      await row.click({ button: 'right' });
      await action(page, command).click();
      const modal = dialog(page, '管理仓库');
      await expect(modal.getByRole('combobox', { name: 'Git 仓库' })).toHaveValue(child);
      await expect(modal.getByRole('combobox', { name: '起点' })).toHaveValue(selected);
      await modal.getByRole('textbox', { name: label }).fill(name);
      await shot(page, info, mode + '-default-' + expected);
      await button(modal, submit).click();
      await expect(modal.locator('.git-sync-row').filter({ hasText: name })).toBeVisible();
      const calls = JSON.parse((await page.locator('body').getAttribute('data-git-sync-calls'))!);
      expect(calls.at(-1)).toMatchObject({ cwd: child, request: { action: expected, from: selected } });
      await modal.locator('.ant-modal-close').click();
    }
  });

  test(mode + ' paged text restores Blame when moving between windows', async ({ page }, info) => {
    await page.setViewportSize({ width: 1280, height: 880 });
    if (mode === 'local') await page.addInitScript(() => Object.assign(window, { __TAURI_INTERNALS__: {} }));
    await page.goto('/e2e/project-browser-terminal-harness.html?mode=' + mode + '&large=1');
    await button(page, '文件浏览').click();
    await page.getByRole('treeitem', { name: 'large.ts', exact: true }).click();
    const editor = page.getByRole('tabpanel', { name: 'large.ts', exact: true });
    await button(editor, '显示 Git Blame').click();
    await expect(editor.locator('.pf-blame-gutter')).toContainText('Alice');
    await button(editor, '下一页').click();
    await expect(page.locator('body')).toHaveAttribute('data-blame-reads', '2');
    await expect(button(editor, '显示 Git Blame')).toHaveAttribute('aria-pressed', 'true');
    await expect(editor.locator('.pf-blame-gutter')).toContainText('Alice');
    await expect(button(editor, '显示行改动')).toHaveCount(0);
    await shot(page, info, mode + '-default-paged-blame');
    await button(editor, '上一页').click();
    await expect(page.locator('body')).toHaveAttribute('data-blame-reads', '3');
    await expect(editor.locator('.pf-blame-gutter')).toContainText('Alice');
  });
  for (const layout of ['default', 'enlarged', 'phone'] as const) {
    if (layout === 'phone' && mode !== 'web') continue;
    const label = mode + '-' + layout;
    if (layout !== 'enlarged') test(label + ' keyboard, reword, cherry-pick, revert and undo',
      async ({ page }, info) => {
        await open(page, mode, layout, 'timelineClean');
        await historyActions(page, info, label);
      });
    test(label + ' timeline search, compare and rewrite', async ({ page }, info) => {
      await open(page, mode, layout, 'timelineClean');
      await historyFlow(page, info, label);
    });
    test(label + ' binary conflict, reopen, abort and skip', async ({ page }, info) => {
      await open(page, mode, layout, 'timelineConflict');
      await conflictFlow(page, info, label);
    });
    test(label + ' Blame, selection history and editor rollback', async ({ page }, info) => {
      await open(page, mode, layout, 'editor');
      await editorFlow(page, info, label);
    });
  }
}
