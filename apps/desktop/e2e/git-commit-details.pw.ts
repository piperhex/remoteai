import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';

type Host = 'local' | 'remote' | 'web';
const button = (root: Page | Locator, name: string) => root.getByRole('button', { name, exact: true });
const rows = (page: Page) => page.locator('.git-history-row');
const details = (page: Page) => page.getByRole('region', { name: '提交详情' });
const clearCaret = 'rgba(0, 0, 0, 0)';

test.use({ launchOptions: testBrowserLaunchOptions({
  args: ['--blink-settings=caretBrowsingEnabled=true'], ignoreDefaultArgs: ['--hide-scrollbars'],
}), actionTimeout: 10_000 });

async function open(page: Page, host: Host, flags: string) {
  await page.route(/^https:\/\/fonts\.(googleapis|gstatic)\.com\//, route => route.abort());
  await page.goto('/e2e/workspace-drawer-harness.html?workflows&mode=' + host + '&' + flags);
  if (host === 'web') {
    await button(page, '打开工具').click();
    await button(page, 'Git').click();
  } else await button(page, '打开 Git').click();
  await page.getByRole('tab', { name: '日志', exact: true }).click();
}

async function shot(page: Page, info: TestInfo, name: string) {
  const panel = page.locator('.git-panel');
  expect(await panel.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await panel.screenshot({ path: info.outputPath(name + '.png'), animations: 'disabled', caret: 'initial' });
}

async function checkSelection(page: Page, subject: string) {
  const section = details(page);
  await expect(section.locator('strong')).toHaveText(subject);
  await expect(section.getByText('origin/main')).toBeVisible();
  await expect(section.locator('strong')).toHaveCSS('caret-color', clearCaret);
  await expect(page.getByRole('dialog', { name: '提交详情' })).toHaveCount(0);
  await expect(button(page, '提交详情')).toHaveCount(0);
}

async function checkCopy(page: Page) {
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { value: {
    writeText: async (text: string) => { document.body.dataset.clipboard = text; },
  } }));
  const copy = async (target: Locator, value: string) => {
    await target.click();
    await expect(page.locator('body')).toHaveAttribute('data-clipboard', value);
  };
  const section = details(page);
  await copy(button(section, '复制提交说明'), '合并工具面板\n\n更新搜索结果和历史记录。');
  await copy(button(section, '复制提交哈希'), 'e950cd31'.padEnd(40, '5'));
  const parent = '72c48df0'.padEnd(40, '4');
  await copy(button(section, '复制提交哈希 ' + parent), parent);
}

for (const host of ['local', 'remote', 'web'] as const) {
  test(host + ' shows details immediately, follows the selected row and keeps comparison separate',
    async ({ page }, info) => {
      await page.setViewportSize({ width: 1440, height: 960 });
      await open(page, host, 'timelineClean&dark');
      const search = page.getByRole('textbox', { name: '搜索提交' });
      await search.fill('Git');
      await expect(search).not.toHaveCSS('caret-color', clearCaret);
      await search.clear();
      await rows(page).first().click();
      await checkSelection(page, '合并工具面板');
      await expect(page.locator('.git-commit-file').first()).toBeInViewport();
      await expect(details(page)).toContainText('c4397ed1');
      await shot(page, info, host + '-merge');
      await checkCopy(page);
      await button(page, '与当前版本比较').click();
      const compare = page.getByRole('dialog', { name: '与当前版本比较' });
      await expect(compare).toContainText('Project notes');
      await compare.locator('.ant-modal-close').click();
      await rows(page).nth(1).press('Alt+Enter');
      await checkSelection(page, '增加 Git 工具');
      await rows(page).nth(2).click({ button: 'right' });
      await page.getByRole('menuitem', { name: '提交详情' }).click();
      await checkSelection(page, '调整聊天界面');
      await rows(page).nth(2).press('ArrowRight');
      await checkSelection(page, '合并工具面板');
    });
}

async function checkOverflow(page: Page, info: TestInfo, name: string) {
  const section = details(page);
  await expect(section.locator('strong')).toHaveText('Merge toolbar changes');
  await expect(section).toContainText('tools/panel-18.ts');
  await expect(section).toBeInViewport({ ratio: .99 });
  const bar = await section.evaluate(el => ({
    width: el.offsetWidth - el.clientWidth,
    fits: el.scrollWidth <= el.clientWidth + 1,
    button: getComputedStyle(el, '::-webkit-scrollbar-button').display,
    inset: getComputedStyle(el, '::-webkit-scrollbar-thumb').borderLeftWidth,
    color: getComputedStyle(el).scrollbarColor,
    edge: Math.round(el.parentElement!.getBoundingClientRect().right - el.getBoundingClientRect().right),
  }));
  expect(bar).toEqual({ width: 8, fits: true, button: 'none', inset: '2px', color: 'auto', edge: 0 });
  await shot(page, info, name + '-long');
  await section.hover();
  await page.mouse.wheel(0, await section.evaluate(el => el.scrollHeight));
  await expect(button(section, '与当前版本比较')).toBeInViewport({ ratio: .99 });
  await shot(page, info, name + '-end');
}

for (const font of [14, 20]) for (const dark of [false, true]) {
  const label = 'local-' + font + (dark ? '-dark' : '-light');
  test(label + ' keeps long messages and branch names within the details pane', async ({ page }, info) => {
    await page.setViewportSize({ width: font === 14 ? 1440 : 940, height: 960 });
    await open(page, 'local', 'gitLog&font=' + font + (dark ? '&dark' : ''));
    await rows(page).nth(2).click();
    await expect(details(page)).toContainText('origin/staging');
    expect(await details(page).evaluate(el => el.scrollHeight === el.clientHeight)).toBe(true);
    await shot(page, info, label + '-short');
    await rows(page).nth(1).click();
    await checkOverflow(page, info, label);
    await rows(page).first().click();
    await expect(details(page).getByText('Bring the latest toolbar changes into staging.')).toBeInViewport();
    expect(await details(page).evaluate(el => el.scrollTop)).toBe(0);
  });
}

test.describe('phone commit details', () => {
  test.use({ hasTouch: true, viewport: { width: 393, height: 820 } });
  for (const font of [14, 20]) {
    test('tap and long-press open the same inline view at font ' + font, async ({ page }, info) => {
      await open(page, 'web', 'timelineClean&font=' + font + (font === 20 ? '&dark' : ''));
      const row = rows(page).first();
      await row.tap();
      await checkSelection(page, '合并工具面板');
      await expect(page.locator('.git-commit-file').first()).toBeInViewport();
      await shot(page, info, 'web-phone-' + font + '-merge');
      await button(page, '返回提交记录').tap();
      const box = (await row.boundingBox())!;
      await row.dispatchEvent('pointerdown', { pointerType: 'touch', button: 0, isPrimary: true,
        clientX: box.x + 12, clientY: box.y + box.height / 2 });
      const item = page.getByRole('menuitem', { name: '提交详情' });
      await expect(item).toBeVisible();
      await row.dispatchEvent('pointerup', { pointerType: 'touch', button: 0, isPrimary: true });
      await item.tap();
      await checkSelection(page, '合并工具面板');
      await button(page, '返回提交记录').tap();
      await expect(row).toBeInViewport();
    });
  }
});
