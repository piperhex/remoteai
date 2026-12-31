import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';
import { largeDiffChecks } from './git-large-diff-checks';

type Host = 'local' | 'remote' | 'web';
interface Layout { host: Host; font: number; dark: boolean; width: number; height: number }
const button = (root: Page | Locator, name: string) => root.getByRole('button', { name, exact: true });
const gap = (pane: Locator, range: string) => pane.locator('[data-range="' + range + '"] button');

async function history(page: Page, url: string, layout: Layout, extra = '') {
  const { host, font, dark, width, height } = layout;
  await page.setViewportSize({ width, height });
  await page.route(/^https:\/\/fonts\.(googleapis|gstatic)\.com\//, route => route.abort());
  await page.goto(url + '?workflows&gitReference&gitFolding&mode=' + host
    + '&font=' + font + (dark ? '&dark' : '') + extra);
  if (host === 'web') {
    await button(page, '打开工具').click();
    await button(page, 'Git').click();
  } else await button(page, '打开 Git').click();
  await page.getByRole('tab', { name: '日志', exact: true }).click();
  await page.locator('.git-history-row').first().click();
  await page.locator('.git-commit-file').first().click();
  const dialog = page.locator('.git-diff-modal');
  await expect(dialog.locator('.git-diff-position')).toHaveText('1 / 5');
  await expect(dialog).toHaveCSS('transform', 'none');
  return dialog;
}

async function shot(page: Page, info: TestInfo, name: string) {
  await page.mouse.move(1, 1);
  const path = info.outputPath(info.title.split(' ')[0] + '-' + name + '.png');
  await page.screenshot({ path, animations: 'disabled', caret: 'initial' });
}

async function successive(page: Page, info: TestInfo, diff: Locator) {
  const left = diff.locator('[data-side="left"]');
  const right = diff.locator('[data-side="right"]');
  await expect(gap(left, '31 … 73')).toBeInViewport();
  await expect(gap(right, '32 … 74')).toBeInViewport();
  await expect(gap(right, '32 … 74')).toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
  await expect(left.locator('[data-fold]')).toHaveCount(6);
  await expect(right.locator('[data-line="26"][data-unpaired]')).toContainText('const limit');
  const marks = await right.locator('[data-line="27"] mark').allTextContents();
  expect(marks.join('').trim()).toBe('2 *');
  await shot(page, info, 'folded');
  const top = (button: Locator) => button.evaluate(el => el.getBoundingClientRect().top);
  const y = await top(gap(right, '32 … 74'));
  await gap(right, '32 … 74').click();
  await expect(gap(left, '35 … 69')).toBeInViewport();
  await expect(gap(right, '36 … 70')).toBeFocused();
  await expect(gap(left, '83 … 125')).toHaveCount(1);
  expect(Math.abs(await top(gap(right, '36 … 70')) - y)).toBeLessThan(2);
  expect(Math.abs(await top(gap(left, '35 … 69')) - y)).toBeLessThan(2);
  await shot(page, info, 'first');
  await gap(left, '35 … 69').click();
  await expect(gap(left, '43 … 61')).toBeFocused();
  await expect(gap(right, '44 … 62')).toBeInViewport();
  await expect(right.locator('[data-line="63"]')).toContainText('return quantity * 27');
  await shot(page, info, 'second');
  await gap(left, '43 … 61').press('Enter');
  await expect(left.locator('[data-fold]')).toHaveCount(5);
  await expect(left.locator('[data-line="52"]')).toHaveCount(1);
  await expect(gap(left, '83 … 125')).toHaveCount(1);
  await expect(diff.locator('.git-diff-position')).toHaveText('1 / 5');
  await shot(page, info, 'opened');
  await page.keyboard.press('F7');
  await expect(right.locator('[data-change="1"]')).toBeInViewport();
  await gap(right, '84 … 126').click({ modifiers: ['Control'] });
  await expect(left.locator('[data-fold]')).toHaveCount(4);
  await expect(diff.locator('.git-diff-position')).toHaveText('2 / 5');
  await button(diff.locator('.git-diff-toolbar'), '展开未修改的行').click();
  await expect(diff.locator('[data-fold]')).toHaveCount(0);
  await button(diff, '折叠未修改的行').click();
  await expect(gap(left, '31 … 73')).toHaveCount(1);
  await expect(right.locator('[data-change="1"]')).toBeInViewport();
  await checkBridge(page, diff, right);
  await page.keyboard.press('Escape');
  await expect(diff).toBeHidden();
  await expect(page.locator('.git-history-row').first()).toHaveAttribute('aria-pressed', 'true');
}

async function checkBridge(page: Page, diff: Locator, right: Locator) {
  const id = await right.locator('[data-range="32 … 74"]').getAttribute('data-fold');
  const link = diff.locator('[data-link="' + id + '"]');
  // A horizontal SVG path has zero geometric height even though its stroke is clickable.
  const point = await link.evaluate(element => {
    const box = element.getBoundingClientRect();
    const x = box.left + box.width / 2;
    const y = box.top + box.height / 2;
    return { x, y, matches: document.elementFromPoint(x, y) === element };
  });
  expect(point.matches).toBe(true);
  await page.mouse.click(point.x, point.y);
  await expect(gap(right, '36 … 70')).toBeInViewport();
}

function boundaryFolds(url: string) {
  test('first and final folds open towards the nearest change after a lazy preview', async ({ page }, info) => {
    const layout = { host: 'local' as const, font: 14, dark: true, width: 1150, height: 790 };
    const diff = await history(page, url, layout, '&lazyContext');
    const left = diff.locator('[data-side="left"]');
    const right = diff.locator('[data-side="right"]');
    await expect(gap(right, '233 … 250')).toHaveCount(1);
    await gap(left, '1 … 22').click();
    await expect(gap(left, '1 … 17')).toBeInViewport();
    await expect(right.locator('[data-line="18"]')).toContainText('quantity * 16');
    await gap(right, '1 … 17').press('Space');
    await expect(gap(left, '1 … 9')).toBeInViewport();
    await shot(page, info, 'start');
    await gap(left, '1 … 9').click();
    await expect(right.locator('[data-line="1"]')).toBeInViewport();
    await right.hover();
    await page.mouse.wheel(0, 10000);
    await expect(gap(right, '234 … 250')).toBeInViewport();
    await gap(right, '234 … 250').click();
    await expect(gap(right, '238 … 250')).toBeInViewport();
    await expect(gap(left, '235 … 247')).toBeInViewport();
    await shot(page, info, 'end');
    await gap(right, '238 … 250').click({ modifiers: ['Shift'] });
    await page.mouse.wheel(0, 10000);
    await expect(right.locator('[data-line="250"]')).toBeInViewport();
    await expect(left.locator('[data-line="247"]')).toBeInViewport();
    await expect(gap(left, '31 … 73')).toHaveCount(1);
    await shot(page, info, 'last-line');
  });
}

function phoneFolds(url: string) {
  test.describe('phone history', () => {
    test.use({ hasTouch: true, isMobile: true });
    for (const font of [14, 18]) for (const dark of [true, false]) {
      test(['phone', font, dark ? 'dark' : 'light'].join('-') + ' taps the separator', async ({ page }, info) => {
        const diff = await history(page, url, { host: 'web', font, dark, width: 393, height: 848 });
        const pane = diff.locator('[data-side="unified"]');
        await expect(gap(pane, '32 … 74')).toBeInViewport();
        await shot(page, info, 'folded');
        await gap(pane, '32 … 74').tap();
        await expect(gap(pane, '36 … 70')).toBeInViewport();
        await expect(gap(pane, '36 … 70')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
        await shot(page, info, 'first');
        await gap(pane, '36 … 70').tap();
        await expect(gap(pane, '44 … 62')).toBeInViewport();
        await shot(page, info, 'second');
        await button(diff, '统一').tap();
        await page.getByRole('menuitem', { name: '并排', exact: true }).tap();
        const left = diff.locator('[data-side="left"]');
        await gap(left, '43 … 61').tap();
        await expect(left.locator('[data-fold]')).toHaveCount(5);
        await expect(diff.locator('[data-side="right"] [data-line="52"]')).toHaveCount(1);
        await expect(gap(left, '83 … 125')).toHaveCount(1);
        await shot(page, info, 'opened');
        await diff.locator('.ant-modal-close').tap();
        await expect(page.locator('.git-commit-file').first()).toContainText('pricing.ts');
        await button(page, '返回提交记录').tap();
        await expect(page.locator('.git-history-row').first()).toBeVisible();
      });
    }
  });
}

export function gitFoldingChecks(hosts: Host[], url: string) {
  test.use({ launchOptions: testBrowserLaunchOptions({
    args: ['--blink-settings=caretBrowsingEnabled=true'], ignoreDefaultArgs: ['--hide-scrollbars'],
  }), actionTimeout: 10_000 });
  largeDiffChecks(hosts, url);
  for (const host of hosts) {
    for (const font of [14, 20]) for (const dark of [true, false]) {
      test([host, font, dark ? 'dark' : 'light'].join('-') + ' opens just the chosen history fold', async ({
        page,
      }, info) => {
        const diff = await history(page, url, { host, font, dark, width: font === 14 ? 1330 : 920, height: 900 });
        await successive(page, info, diff);
      });
    }
  }
  if (hosts.includes('local')) boundaryFolds(url);
  if (hosts.includes('web')) phoneFolds(url);
}
