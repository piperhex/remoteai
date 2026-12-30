import { expect, test, type Page } from '@playwright/test';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';

type Mode = 'local' | 'remote' | 'web';
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const item = (page: Page, name: string) => page.getByRole('menuitemcheckbox', { name, exact: true });
const rows = (page: Page) => page.locator('.git-history-row');
const options = (page: Page) => button(page, '日志显示选项');

test.use({ actionTimeout: 12_000, launchOptions: testBrowserLaunchOptions({
  args: ['--blink-settings=caretBrowsingEnabled=true'], ignoreDefaultArgs: ['--hide-scrollbars'],
}) });
test.setTimeout(75_000);

async function open(page: Page, mode: Mode, layout = 'font=14') {
  await page.goto('/e2e/workspace-drawer-harness.html?mode=' + mode + '&workflows&gitLog&' + layout);
  if (mode === 'web') {
    await button(page, '打开工具').click();
    await button(page, 'Git').click();
  } else await button(page, '打开 Git').click();
  await page.getByRole('tab', { name: '日志', exact: true }).click();
  await expect(rows(page)).toHaveCount(41);
}

async function checkNavigation(page: Page, touch = false) {
  const arrow = button(page, '跳转到提交 abc0002c');
  const back = button(page, '跳转到提交 abc0000a');
  await expect(back).toHaveCount(0);
  if (touch) await arrow.tap();
  else {
    await arrow.hover();
    const preview = page.locator('.gt-edge-preview:visible');
    await expect(preview).toContainText('Merge navigation updates');
    await expect(preview).toContainText('Alice');
    const color = (index: number) => rows(page).nth(index).evaluate(row => getComputedStyle(row).backgroundColor);
    expect(await color(10)).not.toBe(await color(9));
    expect(await color(11)).toBe(await color(12));
    await expect(rows(page)).toHaveCount(41);
    await arrow.click();
  }
  const list = rows(page);
  await expect(list).toHaveCount(68);
  await expect(list.nth(44)).toHaveAttribute('data-jump', 'true');
  await expect(list.nth(44)).toBeFocused();
  await expect(list.nth(44)).toBeInViewport();
  await expect(button(page, '清除筛选')).toHaveCount(0);
  if (touch) await back.tap();
  else await back.click();
  await expect(list.nth(10)).toHaveAttribute('data-jump', 'true');
  await expect(list.nth(10)).toBeFocused();
  await expect(list.nth(10)).toBeInViewport();
  await expect(list.nth(44)).toHaveAttribute('data-jump', 'false');
}

async function checkDisplay(page: Page) {
  const list = rows(page);
  const current = list.nth(1);
  const refs = current.locator('.git-refs');
  await expect(refs).toHaveText('origin & develop');
  const name = refs.locator('.gt-ref-labels em > span:last-child');
  expect(await name.evaluate(node => node.clientWidth >= node.scrollWidth)).toBe(true);
  await expect(refs.locator('svg').last()).toHaveClass(/gt-ref-head/);
  await refs.hover();
  const tooltip = page.locator('.gt-ref-list:visible');
  expect(await tooltip.evaluate(node => node.scrollHeight === node.clientHeight)).toBe(true);
  for (const text of ['HEAD → develop', 'origin/develop', 'v2.1.1', 'v2.1.0']) {
    await expect(tooltip).toContainText(text);
  }
  await expect(list.nth(2)).toHaveAttribute('data-mine', 'true');
  await expect(current).toHaveAttribute('data-current', 'true');
  await expect(current).toHaveAttribute('data-muted', 'true');
  const time = await current.locator('time').getAttribute('datetime');
  await options(page).click();
  await expect(item(page, '紧凑显示分支和标签')).toBeChecked();
  await expect(item(page, '标签名称')).not.toBeChecked();
  await item(page, '完整显示长连线').click();
  await expect(page.locator('.gt-edge-links button')).toHaveCount(0);
  for (const name of ['紧凑显示分支和标签', '标签名称', '使用提交时间', '分支和标签放在左侧',
    '我的提交', '合并提交', '当前分支']) await item(page, name).click();
  await expect(current.locator('time')).not.toHaveAttribute('datetime', time!);
  await expect(refs).toHaveAttribute('data-left', 'true');
  await expect(refs.locator('em')).toHaveCount(4);
  await expect(refs).toContainText('v2.1.0');
  await expect(current).toHaveAttribute('data-current', 'false');
  await expect(current).toHaveAttribute('data-muted', 'false');
  await expect(list.nth(2)).toHaveAttribute('data-mine', 'false');
  await page.locator('.gt-view-menu:visible').getByText('显示列').hover();
  for (const name of ['作者', '日期', '提交哈希']) await item(page, name).click();
  await expect(current.locator('small, time')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(options(page)).toBeFocused();
}

for (const layout of ['font=14', 'font=20&dark']) {
  test('a long tag list scrolls independently at ' + layout, async ({ page }) => {
    await page.setViewportSize({ width: 980, height: 740 });
    await open(page, 'web', layout);
    const refs = rows(page).nth(23).locator('.gt-ref-labels');
    await refs.evaluate(node => node.scrollIntoView({ block: 'center' }));
    await refs.hover();
    const list = page.locator('.gt-ref-list:visible');
    await expect(list).toBeInViewport({ ratio: .99 });
    await expect(list.locator('> span').last()).not.toBeInViewport();
    const bar = await list.evaluate(node => ({
      size: node.offsetWidth - node.clientWidth,
      edge: Math.round(node.closest('.ant-tooltip-inner')!.getBoundingClientRect().right
        - node.getBoundingClientRect().right),
    }));
    expect(bar).toEqual({ size: 8, edge: 0 });
    await list.hover();
    await page.mouse.wheel(0, 1500);
    await expect(list.getByText('v2.0.35', { exact: true })).toBeInViewport();
  });
}

for (const mode of ['local', 'remote', 'web'] as const) {
  test(mode + ' follows the graph across pages and retains log display settings', async ({ page }) => {
    await page.setViewportSize({ width: 1320, height: 820 });
    await open(page, mode);
    await checkNavigation(page);
    await rows(page).nth(10).press('ArrowLeft');
    await expect(rows(page).nth(44)).toBeFocused();
    await rows(page).nth(44).press('ArrowRight');
    await expect(rows(page).nth(10)).toBeFocused();
    await checkDisplay(page);
    await open(page, mode, 'font=18&dark');
    await expect(rows(page).nth(1).locator('small, time')).toHaveCount(0);
    await expect(rows(page).nth(1).locator('.git-refs')).toContainText('v2.1.1');
    await options(page).click();
    await expect(item(page, '完整显示长连线')).toBeChecked();
    await expect(item(page, '当前分支')).not.toBeChecked();
    await page.keyboard.press('Escape');
    await rows(page).nth(1).locator('.gt-ref-labels').click();
    await expect(button(page, '返回提交记录')).toBeVisible();
  });
}

test('compares patches only for the applied branch and clears highlighting with the filter', async ({ page }) => {
  await open(page, 'local');
  await options(page).click();
  await item(page, '尚未拣选的提交').click();
  await page.keyboard.press('Escape');
  await expect(page.getByText(/先按分支筛选/)).toBeVisible();
  await button(page, '筛选提交').click();
  await page.getByRole('textbox', { name: '分支或标签' }).fill('staging');
  await button(page, '应用筛选').click();
  await expect(page.getByText(/先按分支筛选/)).toHaveCount(0);
  await expect(rows(page).first()).toContainText('修复项目搜索');
  await expect(rows(page).first()).toHaveAttribute('data-muted', 'false');
  await expect(rows(page).nth(3)).toHaveAttribute('data-muted', 'true');
  await button(page, '清除筛选').click();
  await expect(rows(page).nth(2)).toHaveAttribute('data-muted', 'false');
});

test.describe('phone log', () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 800 } });
  test('tap jumps both ways and all column choices stay inside the sheet at large sizes', async ({ page }) => {
    await open(page, 'web', 'font=20&dark');
    await rows(page).nth(1).locator('.gt-ref-labels').tap();
    await expect(page.locator('.gt-ref-list:visible')).toContainText('v2.1.0');
    await expect(rows(page)).toHaveCount(41);
    await checkNavigation(page, true);
    await options(page).tap();
    await page.locator('.gt-inline-columns').tap();
    const menu = page.locator('.gt-view-menu:visible .ant-dropdown-menu').first();
    await expect(menu).toBeInViewport({ ratio: .99 });
    for (const name of ['作者', '日期', '提交哈希']) {
      await expect(item(page, name)).toBeInViewport();
      await item(page, name).tap();
    }
    await expect(rows(page).first().locator('small, time')).toHaveCount(0);
    expect(await menu.evaluate(node => node.scrollHeight > node.clientHeight)).toBe(true);
    const rect = (await menu.boundingBox())!;
    const x = rect.x + rect.width / 2;
    const y = rect.y + rect.height - 25;
    const session = await page.context().newCDPSession(page);
    try {
      await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
      for (const dy of [36, 108, 190, 286]) {
        await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y - dy }] });
      }
      await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    } finally { await session.detach(); }
    await expect(item(page, '尚未拣选的提交')).toBeInViewport({ ratio: .99 });
  });
});
