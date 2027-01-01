import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';
import { mobileBlameJourney } from '../../../shared/testing/gitMobileDiffJourney.mts';

type Host = 'local' | 'remote' | 'web';
const file = 'config/devServer.js';
const button = (root: Page | Locator, name: string) => root.getByRole('button', { name, exact: true });
const dialog = (page: Page) => page.locator('.git-diff-modal');
const menu = (page: Page) => page.locator('.git-diff-blame-popup:visible');
const action = (page: Page, name = '显示 Git Blame') => menu(page).getByRole('menuitem', { name });
const row = (pane: Locator, line: number) => pane.locator('[data-blame-line="' + line + '"]');
const number = (pane: Locator, line: number) => row(pane, line).locator('.git-diff-number:not(:empty)').last();
const annotation = (pane: Locator, line: number) => row(pane, line).locator('.git-diff-blame');
const options = { args: ['--blink-settings=caretBrowsingEnabled=true'], ignoreDefaultArgs: ['--hide-scrollbars'] };

async function workspace(page: Page, url: string, host: Host, flags = '') {
  await page.route(/^https:\/\/fonts\.(googleapis|gstatic)\.com\//, route => route.abort());
  await page.goto(url + '?workflows&gitReference&mode=' + host + flags);
  if (host === 'web') {
    await button(page, '打开工具').click();
    await button(page, 'Git').click();
  } else await button(page, '打开 Git').click();
}

async function open(page: Page, url: string, host: Host, flags = '') {
  await workspace(page, url, host, flags);
  await button(page, '查看 ' + file).click();
  const diff = dialog(page);
  await expect(diff).toHaveCSS('transform', 'none');
  await expect(button(diff, '折叠未修改的行')).toBeVisible();
  return diff;
}

async function shot(page: Page, info: TestInfo, name: string) {
  const popup = ['line-menu', 'tablet-menu', 'saved', 'touch-menu', 'touch-details'].includes(name);
  if (popup) await expect(menu(page)).toBeInViewport({ ratio: .99 });
  await expect.poll(() => page.locator('.ant-dropdown:visible').evaluateAll(nodes =>
    nodes.every(node => !node.getAnimations().length && getComputedStyle(node).opacity === '1'))).toBe(true);
  await expect.poll(() => dialog(page).locator('.ant-modal-body')
    .evaluate(body => body.scrollWidth - body.clientWidth)).toBeLessThanOrEqual(1);
  await page.screenshot({ path: info.outputPath(name + '.png'), animations: 'disabled', caret: 'initial' });
  if (popup) await expect(menu(page)).toBeInViewport({ ratio: .99 });
}

async function press(page: Page, target: Locator, move = false) {
  await target.tap({ trial: true });
  const session = await page.context().newCDPSession(page);
  try {
    const box = (await target.boundingBox())!;
    const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
    if (move) await session.send('Input.dispatchTouchEvent', { type: 'touchMove',
      touchPoints: [{ ...point, y: point.y - 42 }] });
    if (move) await page.waitForTimeout(650);
    else await expect(menu(page)).toBeVisible();
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  } finally { await session.detach(); }
}

function desktop(host: Host, url: string) {
  for (const font of [14, 20]) for (const dark of [true, false]) {
    const id = [host, font, dark ? 'dark' : 'light'].join('-');
    test(id + ' opens independent annotations and retains staging selections', async ({ page }, info) => {
      await page.setViewportSize({ width: font === 14 ? 1440 : 980, height: 900 });
      const diff = await open(page, url, host, '&font=' + font + (dark ? '&dark' : ''));
      const left = diff.locator('[data-side="left"]');
      const right = diff.locator('[data-side="right"]');
      const select = diff.getByRole('checkbox', { name: '选择第 1 处改动' });
      await select.check();
      await expect(page.locator('body')).not.toHaveAttribute('data-git-blame', /./);
      await left.locator('code').first().click({ button: 'right' });
      await expect(menu(page)).toHaveCount(0);
      await number(left, 6).click({ button: 'right' });
      await expect(menu(page)).toContainText('Alex Chen');
      await expect(menu(page)).toContainText('2026-12-18 09:15 -0400');
      await expect(menu(page)).toContainText('Adjust the server configuration');
      await shot(page, info, 'line-menu');
      const target = (await number(left, 6).boundingBox())!;
      expect((await menu(page).boundingBox())!.y).toBeGreaterThanOrEqual(target.y + target.height - 1);
      await action(page).click();
      await expect(menu(page)).toHaveCount(0);
      await expect(annotation(left, 6)).toContainText('Alex Chen');
      await expect(annotation(left, 1)).toHaveAccessibleName('林月 · 2026-10-04 16:30');
      await expect(right.locator('.git-diff-blame')).toHaveCount(0);
      await number(right, 6).click({ button: 'right' });
      await expect(menu(page)).toContainText('未提交');
      await action(page).click();
      await expect(annotation(right, 6)).toHaveText('未提交');
      await expect(annotation(right, 7)).toContainText('Alex Chen');
      await expect(select).toBeChecked();
      await expect(diff.locator('.git-diff-edit')).toHaveCount(0);
      await expect(annotation(left, 6)).toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
      await page.mouse.move(1, 1);
      await shot(page, info, 'both-sides');
      await annotation(left, 6).click();
      await expect(action(page, '关闭 Git Blame 批注')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(menu(page)).toHaveCount(0);
      await expect(diff).toBeVisible();
      await number(left, 6).click({ button: 'right' });
      await action(page, '关闭 Git Blame 批注').click();
      await expect(left.locator('.git-diff-blame')).toHaveCount(0);
      await expect(annotation(right, 6)).toBeVisible();
      await expect(page.locator('body')).toHaveAttribute('data-git-blame', /"reads":2/);
      await number(right, 6).click();
      await expect(diff.getByRole('textbox', { name: file })).toBeFocused();
      await expect(diff.getByRole('textbox', { name: file })).not.toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
      await shot(page, info, 'editor');
    });
  }
}

function revisions(host: Host, url: string) {
  test(host + ' history keeps annotations while expanding a fold', async ({ page }, info) => {
    await workspace(page, url, host, '&gitFolding&dark');
    await page.getByRole('tab', { name: '日志', exact: true }).click();
    await page.locator('.git-history-row').first().click();
    await page.locator('.git-commit-file').first().click();
    const diff = dialog(page);
    await expect(diff).toHaveCSS('transform', 'none');
    const right = diff.locator('[data-side="right"]');
    await number(right, 26).click({ button: 'right' });
    await expect(menu(page)).toContainText('Alex Chen');
    await expect(page.locator('body')).toHaveAttribute('data-git-blame', /"kind":"revision"/);
    await action(page).click();
    await right.locator('[data-range="32 … 74"] button').click();
    await expect(annotation(right, 35)).toContainText('Alex Chen');
    await expect(page.locator('body')).toHaveAttribute('data-git-blame', /"reads":1/);
    await shot(page, info, 'history');
  });

  test(host + ' shows blame from the chosen stash', async ({ page }, info) => {
    await workspace(page, url, host);
    await page.getByRole('tab', { name: '贮藏', exact: true }).click();
    await button(page, '查看 src/app.ts').click();
    await expect(dialog(page)).toHaveCSS('transform', 'none');
    const left = dialog(page).locator('[data-side="left"]');
    await number(left, 2).click({ button: 'right' });
    await expect(menu(page)).toContainText('林月');
    await expect(page.locator('body')).toHaveAttribute('data-git-blame', /"kind":"saved"/);
    await shot(page, info, 'saved');
    await action(page).click();
    await expect(annotation(left, 2)).toContainText('林月');
  });
}

function navigation(url: string) {
  test('another number retargets the menu and a right-click in code dismisses it', async ({ page }) => {
    const diff = await open(page, url, 'remote');
    const left = diff.locator('[data-side="left"]');
    await number(left, 6).click({ button: 'right' });
    await expect(menu(page)).toContainText('Alex Chen');
    await number(left, 1).click({ button: 'right' });
    await expect(menu(page)).toContainText('林月');
    await left.locator('code').first().click({ button: 'right' });
    await expect(menu(page)).toHaveCount(0);
    await expect(page.locator('body')).toHaveAttribute('data-git-blame', /"reads":1/);
  });

  test('unified line numbers inspect their own side even after offsets change', async ({ page }) => {
    const diff = await open(page, url, 'remote');
    await button(diff, '并排').click();
    await page.getByRole('menuitem', { name: '统一', exact: true }).click();
    const context = diff.locator('[data-kind="context"][data-line="10"]');
    await context.locator('.git-diff-number').first().click({ button: 'right' });
    await expect(menu(page)).toContainText('林月');
    await expect(page.locator('body')).toHaveAttribute('data-git-blame', /"side":"left"/);
    await page.keyboard.press('Escape');
    await expect(menu(page)).toHaveCount(0);
    await context.locator('.git-diff-number').last().click({ button: 'right' });
    await expect(menu(page)).toContainText('Alex Chen');
    await expect(page.locator('body')).toHaveAttribute('data-git-blame', /"side":"right"/);
  });

  test('annotations stay aligned across virtual scrolling and wrap changes', async ({ page }) => {
    await workspace(page, url, 'remote');
    await button(page, '查看 config/env.config.js').click();
    const diff = dialog(page);
    const right = diff.locator('[data-side="right"]');
    await number(right, 6).click({ button: 'right' });
    await action(page).click();
    await expect(annotation(right, 6)).toHaveText('未提交');
    await button(diff.locator('.git-diff-toolbar'), '展开未修改的行').click();
    await button(diff, '自动换行').click();
    await right.hover();
    await page.mouse.wheel(0, 50000);
    await expect(annotation(right, 500)).toBeInViewport();
    await expect(annotation(right, 500)).toContainText('Alex Chen');
    await expect(annotation(right, 6)).toHaveCount(0);
    expect(await right.locator('.git-diff-blame').count()).toBeLessThan(100);
    await number(right, 500).click({ button: 'right' });
    await expect(menu(page)).toContainText('2026-12-18 09:15 -0400');
    await expect(menu(page)).toBeInViewport({ ratio: .99 });
    await expect(page.locator('body')).toHaveAttribute('data-git-blame', /"reads":1/);
  });
}

function touch(url: string) {
  test.describe('touch', () => {
    test.use({ hasTouch: true, isMobile: true });
    for (const font of [14, 18]) for (const dark of [true, false]) {
      const id = ['phone', font, dark ? 'dark' : 'light'].join('-');
      test(id + ' long press and unified old/new rows', async ({ page }, info) => {
        await page.setViewportSize({ width: 392, height: 848 });
        const diff = await open(page, url, 'web', '&font=' + font + (dark ? '&dark' : ''));
        await mobileBlameJourney({ page, diff, tap: el => el.tap(), hold: el => press(page, el),
          shot: name => shot(page, info, name), back: () => page.keyboard.press('Escape') });
        await press(page, number(diff.locator('[data-side="left"]'), 3), true);
        await expect(menu(page)).toHaveCount(0);
      });
    }

    test('tablet long press opens the same menu as a right-click', async ({ page }, info) => {
      await page.setViewportSize({ width: 1240, height: 790 });
      const diff = await open(page, url, 'web', '&font=14&dark');
      const left = diff.locator('[data-side="left"]');
      await press(page, number(left, 6));
      await expect(menu(page)).toContainText('2026-12-18 09:15 -0400');
      const details = await menu(page).textContent();
      await shot(page, info, 'tablet-menu');
      await page.keyboard.press('Escape');
      await expect(menu(page)).toHaveCount(0);
      await number(left, 6).click({ button: 'right' });
      await expect(menu(page)).toHaveText(details!);
      await action(page).tap();
      await expect(annotation(left, 6)).toContainText('Alex Chen');
      await page.mouse.move(1, 1);
      await shot(page, info, 'tablet-annotations');
    });
  });
}

function failures(url: string) {
  test('stale review prompts a refresh and never guesses the author', async ({ page }) => {
    const diff = await open(page, url, 'local', '&staleBlame');
    await number(diff.locator('[data-side="right"]'), 6).click({ button: 'right' });
    await expect(menu(page)).toContainText('文件已在其他地方更改');
    await expect(action(page)).toBeDisabled();
    await expect(diff.locator('.git-diff-blame')).toHaveCount(0);
  });

  test('older hosts never substitute information from a different file', async ({ page }) => {
    const diff = await open(page, url, 'remote', '&noBlame');
    await number(diff.locator('[data-side="left"]'), 6).click({ button: 'right' });
    await expect(menu(page)).toContainText('请更新项目所在电脑上的应用后重试');
    await expect(action(page)).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(diff).toBeVisible();
    await expect(diff.locator('.git-diff-blame')).toHaveCount(0);
  });

  test('a late response cannot annotate another reviewed file', async ({ page }) => {
    const diff = await open(page, url, 'local', '&slowBlame');
    await number(diff.locator('[data-side="left"]'), 6).click({ button: 'right' });
    await expect(menu(page)).toContainText('正在加载 Git Blame');
    await action(page).click();
    await page.keyboard.press('Alt+ArrowRight');
    await expect(diff.locator('.git-diff-name')).toHaveAttribute('title', 'config/env.config.js');
    await page.waitForTimeout(600);
    await expect(diff.locator('.git-diff-blame')).toHaveCount(0);
  });
}

function languages(url: string) {
  test('offline languages keep authors intact and translate menu actions', async ({ page }) => {
    await page.setViewportSize({ width: 392, height: 848 });
    const diff = await open(page, url, 'web', '&font=18');
    const labels = { zh: '显示 Git Blame', en: 'Annotate with Git Blame',
      ja: 'Git Blame を表示', ru: 'Показать Git Blame' };
    const line = number(diff.locator('[data-kind="remove"]'), 6);
    await line.click({ button: 'right' });
    await expect(menu(page)).toContainText('Alex Chen');
    await page.context().setOffline(true);
    for (const [locale, text] of Object.entries(labels)) {
      await page.evaluate(value => {
        const key = 'codex-switch.web.language.v1';
        localStorage.setItem(key, value);
        window.dispatchEvent(new StorageEvent('storage', { key, newValue: value }));
      }, locale);
      await expect(action(page, text)).toBeVisible();
      await expect(menu(page)).toContainText('Alex Chen');
      await expect(menu(page)).toContainText('2026-12-18 09:15 -0400');
      await expect(menu(page)).toBeInViewport({ ratio: .99 });
    }
  });
}

export function gitDiffBlameChecks(hosts: Host[], url: string) {
  test.use({ launchOptions: testBrowserLaunchOptions(options), actionTimeout: 10_000 });
  test.describe.configure({ timeout: 60_000 });
  for (const host of hosts) {
    desktop(host, url);
    revisions(host, url);
  }
  if (hosts.includes('web')) { touch(url); languages(url); }
  if (hosts.includes('remote')) navigation(url);
  if (hosts.includes('local')) failures(url);
}
