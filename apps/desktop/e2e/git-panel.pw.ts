import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';

type Mode = 'local' | 'remote' | 'web';
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const checkbox = (page: Page, name: string) => page.getByRole('checkbox', { name, exact: true });
const tab = (page: Page, name: string) => page.getByRole('tab', { name, exact: true });
const file = 'config/env.config.js';
const draft = (page: Page) => page.getByRole('textbox', { name: '提交说明', exact: true });

test.use({ launchOptions: testBrowserLaunchOptions({
  args: ['--blink-settings=caretBrowsingEnabled=true'], ignoreDefaultArgs: ['--hide-scrollbars'],
}) });

async function open(page: Page, mode: Mode, options = '') {
  await page.route(/^https:\/\/fonts\.(googleapis|gstatic)\.com\//, route => route.abort());
  await page.goto('/e2e/workspace-drawer-harness.html?workflows&gitReference&mode=' + mode + options);
  if (mode === 'web') {
    await button(page, '打开工具').click();
    await button(page, 'Git').click();
  } else await button(page, '打开 Git').click();
  await expect(button(page, '查看 ' + file)).toBeVisible();
  await expect(checkbox(page, '修正上一次提交')).toBeEnabled();
}

async function shot(page: Page, info: TestInfo, name: string) {
  const panel = page.locator('.git-panel');
  await panel.screenshot({ path: info.outputPath(name + '.png'), animations: 'disabled', caret: 'initial' });
  expect(await panel.evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
}

async function checkPlacement(page: Page) {
  const bounds = await page.locator('.git-commit-form').evaluate(element => {
    const rect = (selector: string) => element.querySelector(selector)!.getBoundingClientRect().toJSON();
    return { amend: rect('.git-amend'), ai: rect('.git-message-options'), editor: rect('textarea') };
  });
  expect(bounds.amend.right).toBeLessThanOrEqual(bounds.ai.left);
  const amendCenter = bounds.amend.y + bounds.amend.height / 2;
  const aiCenter = bounds.ai.y + bounds.ai.height / 2;
  expect(Math.abs(amendCenter - aiCenter)).toBeLessThanOrEqual(1);
  expect(bounds.ai.bottom).toBeLessThanOrEqual(bounds.editor.top);
  expect(Math.abs(bounds.ai.right - bounds.editor.right)).toBeLessThanOrEqual(1);
}

async function draftWithoutSelection(page: Page, info: TestInfo, touch = false) {
  const generate = button(page, 'AI 生成');
  const message = draft(page);
  await expect(generate).toBeEnabled();
  await expect(checkbox(page, '全选')).not.toBeChecked();
  await shot(page, info, 'draft-ready');
  if (touch) await generate.tap();
  else await generate.click();
  await expect(message).toHaveValue('feat: 更新 config/devServer.js、config/env.config.js、work/tools/preview.dat');
  await expect(message).toBeEditable();
  await expect(page.locator('.git-change-tree input:checked')).toHaveCount(0);
  await expect(button(page, '预览提交')).toBeDisabled();
  await expect(button(page, '提交 0 个文件')).toBeDisabled();
  await expect(button(page, '提交并推送')).toBeDisabled();
  await shot(page, info, 'draft-filled');
  await message.fill('edited');
  await message.press('Control+Enter');
  await expect(message).toHaveValue('edited');
  await expect(generate).toBeDisabled();
  await expect(page.locator('.git-commit-preview')).toHaveCount(0);
  await message.fill('');
}

for (const mode of ['local', 'remote', 'web'] as const) {
  for (const large of [false, true]) {
    test(`${mode} Git panel ${large ? 'large light' : 'default dark'}`, async ({ page }, info) => {
      await page.setViewportSize({ width: large ? 960 : 1440, height: 960 });
      await open(page, mode, large ? '&font=20' : '&font=14&dark');
      await expect(page.locator('.git-tabs [role=tab]')).toHaveText(['提交', '搁置', '贮藏', '日志']);
      await draftWithoutSelection(page, info);
      const row = button(page, '查看 ' + file);
      await row.click();
      const diff = page.locator('.git-diff-modal');
      await expect(diff.locator('.git-diff-content')).toBeVisible();
      await expect(checkbox(page, '选择 ' + file)).not.toBeChecked();
      await page.keyboard.press('Escape');
      await expect(diff).toBeHidden();
      await expect(row).toBeFocused();
      await expect(checkbox(page, '选择 ' + file)).not.toBeChecked();
      await expect(row).toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
      await shot(page, info, 'commit');
      await checkPlacement(page);
      await row.press('Space');
      await expect(checkbox(page, '选择 ' + file)).toBeChecked();
      await expect(button(page, 'AI 生成')).toBeEnabled();
      await shot(page, info, 'ready');
      await button(page, 'AI 生成').click();
      await expect(draft(page)).toHaveValue('feat: 更新 ' + file);
      await draft(page).focus();
      await expect(draft(page)).not.toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
      await shot(page, info, 'ai');
      await tab(page, '日志').click();
      await page.locator('.git-history-row').first().click();
      await expect(page.locator('.git-commit-file').first()).toBeVisible();
      await expect(page.locator('.git-history-row').first()).toHaveAttribute('aria-pressed', 'true');
      await shot(page, info, 'log');
      await tab(page, '贮藏').click();
      await expect(page.locator('.git-saved-list')).toContainText('navigation draft');
      await expect(button(page, '查看 src/app.ts')).toBeVisible();
      await shot(page, info, 'stash');
      await tab(page, '搁置').click();
      await expect(page.locator('.git-saved-tab')).toContainText('还没有搁置的改动');
      await shot(page, info, 'shelf');
      await tab(page, '搁置').press('Home');
      await expect(tab(page, '提交')).toHaveAttribute('aria-selected', 'true');
      await expect(checkbox(page, '选择 ' + file)).toBeChecked();
      await expect(draft(page)).toHaveValue('feat: 更新 ' + file);
    });
  }
}

test('amend, recent messages, resize and keyboard navigation preserve manual edits', async ({ page }, info) => {
  await open(page, 'local', '&dark');
  const amend = checkbox(page, '修正上一次提交');
  const message = draft(page);
  await amend.check();
  await expect(message).toHaveValue('feat: adjust toolbar');
  const previous = page.locator('.git-revision-file');
  await expect(previous.first()).toContainText('feat: adjust toolbar');
  await expect(previous.getByRole('checkbox')).toHaveCount(0);
  await shot(page, info, 'amend');
  await previous.getByRole('button', { name: '查看 docs/工具说明.md' }).click();
  const review = page.getByRole('dialog', { name: '文件更改详情', exact: true });
  await expect(review).toContainText('committed change');
  await review.getByRole('button', { name: '改动文件', exact: true }).click();
  await page.locator('.git-diff-file-list:visible').getByRole('button', { name: 'src/chat/tools.ts' }).click();
  await expect(review.locator('.git-diff-name')).toHaveAttribute('title', 'src/chat/tools.ts');
  await expect(review).toContainText('committed change');
  await expect(page.locator('.git-diff-file-list:visible')).toHaveCount(0);
  await expect(review).toHaveCSS('transform', 'none');
  await page.screenshot({ path: info.outputPath('amend-diff.png'), animations: 'disabled', caret: 'initial' });
  await review.locator('.ant-modal-close').click();
  await expect(amend).toBeChecked();
  await expect(message).toHaveValue('feat: adjust toolbar');
  await amend.uncheck();
  await expect(previous).toHaveCount(0);
  await expect(message).toHaveValue('');
  await amend.check();
  await message.fill('manual draft');
  await amend.uncheck();
  await expect(message).toHaveValue('manual draft');
  await expect(button(page, 'AI 生成')).toBeDisabled();
  await button(page, '最近的提交说明').click();
  await button(page, 'fix: restore session').click();
  await expect(message).toHaveValue('fix: restore session');
  const before = (await message.boundingBox())!.height;
  const separator = page.getByRole('separator', { name: '调整提交说明区域的高度' });
  await separator.press('ArrowUp');
  expect((await message.boundingBox())!.height).toBeGreaterThan(before);
  await separator.press('Enter');
  expect((await message.boundingBox())!.height).toBe(before);
  const row = button(page, '查看 ' + file);
  await row.focus();
  await row.press('ArrowLeft');
  const folder = button(page, '展开或收起 config');
  await expect(folder).toBeFocused();
  await folder.press('ArrowLeft');
  await expect(row).toHaveCount(0);
  await button(page, '全部展开').click();
  await row.press('Enter');
  await expect(page.locator('.git-diff-modal')).toBeVisible();
});

test('Git keyboard shortcuts keep amend confirmation and the log link tied to the last commit', async ({ page }) => {
  await open(page, 'local', '&dark');
  const row = button(page, '查看 ' + file);
  await row.focus();
  await row.press('Control+d');
  const review = page.locator('.git-diff-modal');
  await expect(review).toBeVisible();
  await review.locator('.ant-modal-close').press('Escape');
  await expect(review).toBeHidden();
  await checkbox(page, '选择 ' + file).check();
  await checkbox(page, '修正上一次提交').check();
  const preview = page.getByRole('dialog', { name: '预览提交', exact: true });
  for (const [key, submit] of [['Control+Enter', '提交 1 个文件'], ['Control+Alt+Enter', '继续推送设置']]) {
    await draft(page).press(key);
    const confirm = preview.getByRole('button', { name: submit, exact: true });
    await expect(confirm).toBeEnabled();
    await confirm.press('Escape');
    await expect(preview).toBeHidden();
    await expect(draft(page)).toHaveValue('feat: adjust toolbar');
  }
  await button(page, '上一次提交').click();
  await button(page, '在日志中查看提交').click();
  await expect(tab(page, '日志')).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('.git-history-row[aria-pressed="true"]')).toContainText('e950cd31');
});

test('inline shelf keeps drafts and uses the selected files for save and restore', async ({ page }, info) => {
  await open(page, 'remote', '&dark');
  await draft(page).fill('draft for later');
  await tab(page, '搁置').click();
  await button(page, '搁置所选改动').click();
  await expect(page.locator('.git-saved-content')).toContainText('请先在“提交”中勾选这个仓库的文件。');
  await button(page, '提交').click();
  await checkbox(page, '选择 ' + file).check();
  await tab(page, '搁置').click();
  await button(page, '搁置所选改动').click();
  await expect(page.locator('.git-saved-content')).toContainText(file);
  await expect(page.getByRole('button', { name: /^搁\s*置$/ })).toBeDisabled();
  await page.getByRole('textbox', { name: '为改动命名' }).fill('Review toolbar');
  await page.getByRole('button', { name: /^搁\s*置$/ }).click();
  await page.getByRole('button', { name: /^确\s*认$/ }).click();
  const body = page.locator('body');
  await expect(body).toHaveAttribute('data-git-workspace-write', /"shelve":true/);
  await expect(body).toHaveAttribute('data-git-workspace-write', /config\/env.config.js/);
  await expect(page.locator('.git-saved-list')).toContainText('Review toolbar');
  await expect(page.locator('.git-saved-list')).not.toContainText('navigation draft');
  await button(page, '查看 src/app.ts').click();
  const diff = page.locator('.git-diff-modal');
  await expect(diff).toContainText('ready: true');
  await expect(diff).toContainText('Review toolbar');
  await expect(button(page, '保存补丁')).toBeVisible();
  await expect(diff).toHaveCSS('opacity', '1');
  await expect(diff).toHaveCSS('transform', 'none');
  await page.screenshot({ path: info.outputPath('shelf-diff.png'), animations: 'disabled', caret: 'initial' });
  await diff.locator('.ant-modal-close').click();
  await expect(diff).toBeHidden();
  await checkbox(page, 'src').check();
  await expect(checkbox(page, 'src/app.ts')).toBeChecked();
  await shot(page, info, 'shelf-preview');
  await button(page, '恢复所选文件').click();
  await page.getByRole('button', { name: /^确\s*认$/ }).click();
  await expect(body).toHaveAttribute('data-git-workspace-write', /"action":"applySave"/);
  expect(JSON.parse((await body.getAttribute('data-git-workspace-write'))!)).toMatchObject({
    id: 'shelf:test', paths: ['src/app.ts'], restoreIndex: false,
  });
  await expect(page.locator('.git-saved-list')).toContainText('Review toolbar');
  await tab(page, '提交').click();
  await expect(draft(page)).toHaveValue('draft for later');
});

async function changeLanguage(page: Page, language: string) {
  await page.evaluate(value => {
    const key = 'codex-switch.web.language.v1';
    localStorage.setItem(key, value);
    window.dispatchEvent(new StorageEvent('storage', { key, newValue: value }));
  }, language);
}

for (const mode of ['local', 'remote', 'web'] as const) {
  for (const large of [false, true]) {
    test(`${mode} narrow drawer ${large ? 'large dark' : 'default light'}`, async ({ page, context }, info) => {
      await page.setViewportSize({ width: 960, height: 810 });
      await open(page, mode, large ? '&dark&font=20' : '&font=14');
      await draft(page).fill('test: keep draft');
      await button(page, '最小化 Git').click();
      await expect(page.locator('.git-panel')).toBeHidden();
      if (mode === 'web') {
        await button(page, '打开工具').click();
        await button(page, 'Git').click();
      } else await button(page, '打开 Git').click();
      await expect(draft(page)).toHaveValue('test: keep draft');
      await page.getByRole('separator', { name: '调整详情抽屉宽度' }).press('Home');
      await expect.poll(async () => (await page.locator('.git-panel').boundingBox())!.width).toBeLessThan(310);
      await checkbox(page, '选择 ' + file).check();
      await shot(page, info, 'narrow');
      await checkPlacement(page);
      if (mode !== 'web') return;
      await context.setOffline(true);
      for (const [locale, title] of [['en', 'Log'], ['ja', 'ログ'], ['ru', 'Журнал'], ['zh', '日志']]) {
        await changeLanguage(page, locale);
        await expect(tab(page, title)).toBeVisible();
        await expect(page.locator('.git-panel')).not.toContainText('client.');
        await expect(page.locator('.git-commit-form textarea')).toHaveValue('test: keep draft');
        await shot(page, info, 'narrow-' + locale);
        await checkPlacement(page);
      }
      await button(page, '展开详情抽屉').click();
      await changeLanguage(page, 'en');
      await expect(tab(page, 'Log')).toBeVisible();
      await shot(page, info, 'wide-en');
      await tab(page, 'Log').click();
      await page.locator('.git-history-row').first().click();
      await expect(page.locator('.git-commit-file').first()).toBeVisible();
      await shot(page, info, 'wide-log');
    });
  }
}

test('web narrow drawer at maximum font keeps the commit controls in view', async ({ page }, info) => {
  await page.setViewportSize({ width: 960, height: 810 });
  await open(page, 'web', '&dark&font=24');
  await page.getByRole('separator', { name: '调整详情抽屉宽度' }).press('Home');
  await checkbox(page, '选择 ' + file).check();
  await draft(page).fill('test: preserve draft');
  const actions = page.locator('.git-commit-actions');
  for (const locale of ['zh', 'en', 'ja', 'ru']) {
    await changeLanguage(page, locale);
    await checkPlacement(page);
    await expect(actions).toBeInViewport({ ratio: 1 });
    await expect(page.locator('.git-generate-message svg')).toBeInViewport({ ratio: 1 });
    await expect(page.locator('.git-change-tree')).toBeInViewport({ ratio: 1 });
    await shot(page, info, 'narrow-' + locale);
  }
});

async function compareFileMenus(page: Page, info: TestInfo) {
  const row = button(page, '查看 src/app.ts');
  const menu = page.getByRole('menu');
  await row.click({ button: 'right' });
  await expect(menu).toBeVisible();
  const actions = await menu.getByRole('menuitem').allTextContents();
  expect(actions).toContain('查看并选择改动');
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  const box = (await row.boundingBox())!;
  const session = await page.context().newCDPSession(page);
  await session.send('Input.dispatchTouchEvent', { type: 'touchStart',
    touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }] });
  await expect(menu).toBeVisible();
  await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await session.detach();
  await expect(menu.getByRole('menuitem')).toHaveText(actions);
  await page.screenshot({ path: info.outputPath('menu.png'), animations: 'disabled', caret: 'initial' });
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(page.locator('.git-diff-modal')).toHaveCount(0);
}

async function swipeChanges(page: Page, info: TestInfo) {
  const tree = page.locator('.git-change-tree');
  if (!await tree.evaluate(element => element.scrollHeight > element.clientHeight)) return;
  const row = (await tree.boundingBox())!;
  const session = await page.context().newCDPSession(page);
  const swipe = (direction: number) => session.send('Input.synthesizeScrollGesture', {
    x: row.x + row.width * .75, y: row.y + row.height / 2, gestureSourceType: 'touch',
    yDistance: -direction * row.height * .38, preventFling: true, speed: 350,
  });
  try {
    await swipe(1);
    await expect(button(page, '查看 新文件 [1].txt')).toBeVisible();
    await shot(page, info, 'scroll');
    await swipe(-1);
    await expect.poll(() => tree.evaluate(element => element.scrollTop)).toBeLessThanOrEqual(1);
  } finally { await session.detach(); }
}

async function phoneTabs(page: Page, info: TestInfo) {
  await tab(page, '贮藏').tap();
  await expect(button(page, '查看 src/app.ts')).toBeVisible();
  await shot(page, info, 'stash');
  await tab(page, '搁置').tap();
  await expect(page.locator('.git-saved-tab')).toContainText('还没有搁置的改动');
  await shot(page, info, 'shelf');
  await tab(page, '日志').tap();
  const row = page.locator('.git-history-row').first();
  await expect(row).toBeVisible();
  await shot(page, info, 'log');
  await row.tap();
  await expect(page.locator('.git-commit-file').first()).toBeVisible();
  await shot(page, info, 'files');
  await button(page, '返回提交记录').tap();
  await expect(row).toBeVisible();
  await tab(page, '提交').tap();
}

test.describe('phone Git panel', () => {
  test.use({ viewport: { width: 393, height: 848 }, hasTouch: true, isMobile: true });
  for (const font of [14, 18]) for (const dark of [false, true]) {
    test(`phone AI draft ${font} ${dark ? 'dark' : 'light'}`, async ({ page }, info) => {
      await open(page, 'web', '&font=' + font + (dark ? '&dark' : ''));
      await draftWithoutSelection(page, info, true);
      await checkbox(page, '选择 ' + file).tap();
      await button(page, 'AI 生成').tap();
      await expect(draft(page)).toHaveValue('feat: 更新 ' + file);
      await shot(page, info, 'draft-selected');
    });
  }

  test('a worktree status leaves room for the branch name at enlarged size', async ({ page }) => {
    await open(page, 'web', '&font=18&dark');
    await button(page, '切换分支').tap();
    await button(page, '管理分支').tap();
    const row = page.locator('.git-sync-reference').filter({ hasText: 'release' });
    await expect(row.locator('small')).toBeVisible();
    const lines = await row.locator('.git-sync-label').evaluate(label => {
      const range = document.createRange();
      range.selectNodeContents(label);
      return range.getClientRects().length;
    });
    expect(lines).toBe(1);
  });

  for (const font of [14, 18]) for (const dark of [false, true]) {
    test(`web ${font} ${dark ? 'dark' : 'light'}`, async ({ page }, info) => {
      await page.route(/^https:\/\/fonts\.(googleapis|gstatic)\.com\//, route => route.abort());
      await page.goto('/e2e/workspace-drawer-harness.html?mode=web&workflows&font=' + font + (dark ? '&dark' : ''));
      await button(page, '打开工具').tap();
      await button(page, 'Git').tap();
      const selected = checkbox(page, '选择 src/app.ts');
      await expect(selected).toBeVisible();
      await expect(checkbox(page, '修正上一次提交')).toBeEnabled();
      await shot(page, info, 'commit');
      await checkPlacement(page);
      await swipeChanges(page, info);
      await selected.tap();
      await expect(selected).toBeChecked();
      await button(page, 'AI 生成').tap();
      await expect(draft(page)).toHaveValue('feat: 更新 src/app.ts');
      await shot(page, info, 'ai');
      const auto = checkbox(page, '自动生成提交说明');
      await auto.tap();
      await expect(draft(page)).toBeDisabled();
      await shot(page, info, 'auto');
      await auto.tap();
      await expect(draft(page)).toBeEnabled();
      await compareFileMenus(page, info);
      await phoneTabs(page, info);
      await expect(draft(page)).toHaveValue('feat: 更新 src/app.ts');
      await expect(selected).toBeChecked();
      await button(page, '最小化 Git').tap();
      await expect(page.getByRole('dialog', { name: 'Git', exact: true })).toBeHidden();
      await button(page, '打开工具').tap();
      await button(page, 'Git').tap();
      await expect(draft(page)).toHaveValue('feat: 更新 src/app.ts');
      await expect(selected).toBeChecked();
    });
  }
});
