import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';

type Host = 'local' | 'remote' | 'web';
interface Layout { host: Host; font: number; dark: boolean; width: number; height: number }
const file = 'config/devServer.js';
const button = (root: Page | Locator, name: string) => root.getByRole('button', { name, exact: true });
const check = (root: Page | Locator, name: string) => root.getByRole('checkbox', { name, exact: true });
const dialog = (page: Page) => page.locator('.git-diff-modal');
const fileButton = (page: Page) => button(page, '查看 ' + file);

test.use({ launchOptions: testBrowserLaunchOptions({
  args: ['--blink-settings=caretBrowsingEnabled=true'], ignoreDefaultArgs: ['--hide-scrollbars'],
}), actionTimeout: 10_000 });

async function openGit(page: Page, layout: Layout, fixture = 'workflows&gitReference') {
  const { host, dark, font, width, height } = layout;
  await page.setViewportSize({ width, height });
  await page.route(/^https:\/\/fonts\.(googleapis|gstatic)\.com\//, route => route.abort());
  await page.goto('/e2e/workspace-drawer-harness.html?mode=' + host + '&' + fixture
    + '&font=' + font + (dark ? '&dark' : ''));
  if (host === 'web') {
    await button(page, '打开工具').click();
    await button(page, 'Git').click();
  } else await button(page, '打开 Git').click();
  await expect(page.locator('.git-change-tree')).toBeVisible();
}

async function shot(page: Page, info: TestInfo, name: string) {
  await expect.poll(() => page.locator('.ant-popover:visible').evaluateAll(nodes =>
    nodes.every(node => !node.getAnimations().length && getComputedStyle(node).opacity === '1'))).toBe(true);
  const body = dialog(page).locator('.ant-modal-body');
  if (await body.isVisible()) {
    await expect.poll(() => dialog(page).evaluate(el => el.getAnimations().length)).toBe(0);
    expect(await body.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    await expect(dialog(page).locator('.git-diff-name strong')).toBeInViewport();
  }
  await page.screenshot({ path: info.outputPath(name + '.png'), animations: 'disabled', caret: 'initial' });
}

async function choose(page: Page, from: string, to: string) {
  await button(dialog(page), from).click();
  const option = page.getByRole('menuitem', { name: to, exact: true });
  await expect(option).toBeInViewport({ ratio: .99 });
  await option.click();
  await expect(button(dialog(page), to)).toBeVisible();
}

async function openPicker(page: Page) {
  await button(dialog(page), '改动文件').click();
  const list = page.locator('.git-diff-file-list:visible');
  await expect(list).toBeInViewport({ ratio: .99 });
  await expect.poll(() => list.evaluate(el => {
    const popup = el.closest('.ant-popover');
    return popup && getComputedStyle(popup).opacity === '1' && !popup.getAnimations().length;
  })).toBe(true);
  const popover = list.locator('xpath=ancestor::*[contains(@class, "ant-popover-inner")][1]');
  await expect.poll(() => popover.evaluate(el => {
    const bounds = el.getBoundingClientRect();
    return bounds.left >= 0 && bounds.right <= innerWidth + 1 && bounds.width <= 401;
  })).toBe(true);
  return list;
}

async function verifyBridge(diff: Locator) {
  await expect(diff.locator('.git-diff-bridge path[data-tone]')).toHaveCount(4);
  const edges = await diff.evaluate(root => {
    const blocks = (side: string) => root.querySelectorAll('[data-side="' + side + '"] [data-change]');
    const sides = [blocks('left'), blocks('right')];
    const paths = root.querySelectorAll<SVGPathElement>('.git-diff-bridge path[data-tone]');
    return Array.from(paths, (path, index) => {
      const bounds = path.getBoundingClientRect();
      const rows = sides.map(side => side[index].getBoundingClientRect());
      return [Math.abs(bounds.top - Math.min(...rows.map(row => row.top))),
        Math.abs(bounds.bottom - Math.max(...rows.map(row => row.bottom)))];
    });
  });
  expect(Math.max(...edges.flat())).toBeLessThanOrEqual(1.5);
}

async function verifyNavigation(page: Page, info: TestInfo) {
  const diff = dialog(page);
  await expect(diff.locator('.git-diff-pane')).toHaveCount(2);
  await expect(diff.locator('.git-diff-position')).toHaveText('1 / 4');
  await expect(diff.locator('[data-side="left"] [data-change="0"]')).toContainText('3000');
  await expect(diff.locator('[data-side="right"] [data-change="0"]')).toContainText('8080');
  await expect(button(diff, '折叠未修改的行')).toBeVisible();
  await expect(diff.locator('[data-side="left"] [data-change="0"] mark')).toHaveText('3000');
  await expect(diff.locator('[data-side="right"] [data-change="0"] mark')).toHaveText('8080');
  await expect(button(diff, '下一处改动')).toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
  await shot(page, info, 'split');
  await verifyBridge(diff);
  await check(diff, '选择第 1 处改动').check();
  await expect(check(diff, '选择新增的第 6 行')).toBeChecked();
  await expect(check(diff, '选择删除的第 6 行')).toBeChecked();
  await page.keyboard.press('F7');
  await expect(diff.locator('.git-diff-position')).toHaveText('2 / 4');
  await expect(diff.locator('.git-diff-bridge path[data-current=true]')).toHaveAttribute('data-tone', 'deleted');
  await page.keyboard.press('Shift+F7');
  await expect(diff.locator('.git-diff-position')).toHaveText('1 / 4');
  await button(diff, '折叠未修改的行').click();
  await expect(diff.locator('.git-diff-gap')).toHaveCount(4);
  await shot(page, info, 'collapsed');
  await diff.locator('.git-diff-gap button').first().click();
  await expect(diff.locator('.git-diff-gap')).toHaveCount(2);
  await expect(check(diff, '选择第 1 处改动')).toBeChecked();
  await button(diff.locator('.git-diff-toolbar'), '展开未修改的行').click();
  await expect(diff.locator('.git-diff-gap')).toHaveCount(0);
  await choose(page, '按词高亮', '按行高亮');
  await expect(diff.locator('mark')).toHaveCount(0);
  await choose(page, '按行高亮', '按词高亮');
  await expect(diff.locator('mark').first()).toBeVisible();
  await choose(page, '并排', '统一');
  await expect(diff.locator('[data-side="unified"]')).toBeVisible();
  await shot(page, info, 'unified');
}

async function verifyFiles(page: Page, info: TestInfo) {
  const diff = dialog(page);
  await page.keyboard.press('Alt+ArrowRight');
  await expect(diff.locator('.git-diff-name')).toHaveAttribute('title', 'config/env.config.js');
  await expect(diff.locator('.git-diff-actions')).toContainText('已选 0 行');
  const list = await openPicker(page);
  await expect(list.getByRole('button')).toHaveCount(3);
  expect(await list.evaluate(el => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);
  await shot(page, info, 'files');
  await list.getByRole('button', { name: file, exact: true }).click();
  await expect(check(diff, '选择第 1 处改动')).toBeChecked();
  await choose(page, '保留空白', '忽略空白');
  await expect(diff.locator('.git-diff-actions')).toHaveCount(0);
  await choose(page, '忽略空白', '保留空白');
  await expect(check(diff, '选择新增的第 6 行')).toBeChecked();
  await choose(page, '统一', '并排');
  await button(diff, '全屏浏览').click();
  await expect(diff).toHaveClass(/git-diff-full/);
  await verifyBridge(diff);
  await shot(page, info, 'maximized');
  await button(diff, '退出全屏').click();
  await page.keyboard.press('Escape');
  await expect(diff).toBeHidden();
  await expect(fileButton(page)).toBeFocused();
}

for (const host of ['local', 'remote', 'web'] as const) {
  for (const font of [14, 20]) for (const dark of [true, false]) {
    const layout = { host, dark, font, width: font === 14 ? 1440 : 980, height: 960 };
    const id = [host, font, dark ? 'dark' : 'light'].join('-');
    test(id + ' single click opens a comparison and preserves the draft', async ({ page }, info) => {
      await openGit(page, layout);
      const selected = check(page, '选择 ' + file);
      const draft = page.getByRole('textbox', { name: '提交说明', exact: true });
      await selected.check();
      await expect(dialog(page)).toHaveCount(0);
      await button(page, 'AI 生成').click();
      await expect(draft).toHaveValue('feat: 更新 ' + file);
      await fileButton(page).click();
      await verifyNavigation(page, info);
      await verifyFiles(page, info);
      await expect(selected).toBeChecked();
      await expect(draft).toHaveValue('feat: 更新 ' + file);
      await shot(page, info, 'returned');
    });
  }
}

const normal: Layout = { host: 'local', width: 1420, height: 880, dark: true, font: 14 };

test('F4 opens the current source line and protects edits on Escape', async ({ page }, info) => {
  await openGit(page, normal);
  await fileButton(page).click();
  const diff = dialog(page);
  await expect(button(diff, '折叠未修改的行')).toBeVisible();
  await page.keyboard.press('F4');
  const editor = diff.getByRole('textbox', { name: file });
  await expect(editor).toBeFocused();
  expect(await editor.evaluate((el: HTMLTextAreaElement) =>
    el.value.substring(el.selectionStart, el.selectionEnd))).toContain('8080');
  await expect(editor).not.toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
  await editor.press('End');
  await editor.pressSequentially(' ');
  await shot(page, info, 'editor');
  await editor.press('Escape');
  const confirm = page.locator('.ant-popconfirm:visible');
  await expect(confirm).toContainText('放弃尚未保存的修改');
  await shot(page, info, 'unsaved');
  await editor.press('Escape');
  await expect(confirm).toBeHidden();
  await expect(editor).toHaveValue(/8080, /);
  await button(diff, '返回差异').click();
  await confirm.getByRole('button', { name: '回退' }).click();
  await expect(diff.locator('.git-diff-content')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(diff).toBeHidden();
});

test('repeatedly opening a long gap preserves the anchor, line picks, and the original patch', async ({
  page,
}, info) => {
  await openGit(page, { ...normal, host: 'remote', dark: true, width: 1180, height: 690 });
  await button(page, '查看 config/env.config.js').click();
  const diff = dialog(page);
  const pane = diff.locator('[data-side="right"]');
  const choice = check(diff, '选择第 1 处改动');
  await choice.check();
  await expect(diff).toHaveCSS('transform', 'none');
  const gap = (range: string) => pane.locator('[data-range="' + range + '"] button');
  const top = (row: Locator) => row.evaluate(el => el.getBoundingClientRect().top);
  const start = await top(gap('13 … 486'));
  for (const range of ['13 … 486', '17 … 482', '25 … 474', '41 … 458', '73 … 426', '137 … 362']) {
    const separator = gap(range);
    await expect(separator).toBeInViewport();
    expect(Math.abs(await top(separator) - start)).toBeLessThan(2);
    await separator.click();
  }
  await expect(pane.locator('[data-line="137"]')).toBeInViewport();
  expect(Math.abs(await top(pane.locator('[data-line="137"]')) - start)).toBeLessThan(2);
  const opposite = diff.locator('[data-side="left"] [data-line="135"]');
  expect(Math.abs(await top(opposite) - start)).toBeLessThan(2);
  await expect(diff.locator('.git-diff-actions')).toContainText('已选 4 行');
  await shot(page, info, 'long-opened');
  await page.keyboard.press('F7');
  await expect(pane.locator('[data-change="1"]')).toBeInViewport();
  await page.keyboard.press('Shift+F7');
  await expect(choice).toBeChecked();
  await button(diff.locator('.git-diff-toolbar'), '展开未修改的行').click();
  await button(diff, '折叠未修改的行').click();
  await expect(choice).toBeChecked();
  await expect(gap('13 … 486')).toBeVisible();
});

async function scrollToEnd(page: Page, diff: Locator) {
  const left = diff.locator('[data-side="left"]');
  const right = diff.locator('[data-side="right"]');
  const offset = (pane: Locator) => pane.evaluate(el => el.scrollTop);
  await left.hover();
  await page.mouse.wheel(0, 540);
  await expect.poll(() => offset(right)).toBeGreaterThan(100);
  await button(diff, '同步滚动').click();
  await expect(button(diff, '同步滚动')).toHaveAttribute('aria-pressed', 'false');
  const preserved = await offset(right);
  await left.hover();
  await page.mouse.wheel(0, 460);
  await expect.poll(() => offset(left)).toBeGreaterThan(800);
  expect(await offset(right)).toBe(preserved);
  await button(diff, '同步滚动').click();
  await right.hover();
  for (const rows of [400, 500]) {
    await page.mouse.wheel(0, 30_000);
    await expect.poll(() => right.locator('.git-diff-line').count()).toBeGreaterThanOrEqual(rows - 1);
  }
  await page.mouse.wheel(0, 30_000);
  await expect(right.getByText(/option500 /)).toBeInViewport();
  await expect(left.getByText(/option500 /)).toBeInViewport();
}

for (const host of ['local', 'remote', 'web'] as const) {
  for (const [font, dark] of [[14, true], [20, false]] as const) {
    test(host + '-' + font + ' scrolls and jumps through a long file', async ({ page }, info) => {
      await openGit(page, { ...normal, host, font, dark, width: 1100 });
      await button(page, '查看 config/env.config.js').click();
      const diff = dialog(page);
      await button(diff.locator('.git-diff-toolbar'), '展开未修改的行').click();
      await expect(button(diff, '折叠未修改的行')).toBeVisible();
      await scrollToEnd(page, diff);
      await page.keyboard.press('F7');
      const right = diff.locator('[data-side="right"]');
      await expect(right.locator('[data-change="1"]')).toBeInViewport();
      await expect(right.locator('[data-current=true] code')).toContainText('option491');
      await shot(page, info, 'bottom');
      await page.keyboard.press('Shift+F7');
      await expect(right.locator('[data-change="0"]')).toBeInViewport();
      await page.keyboard.press('F7');
      await expect(right.locator('[data-change="1"]')).toBeInViewport();
      await dialog(page).locator('.ant-modal-close').click();
    });
  }
}

for (const host of ['local', 'remote', 'web'] as const) {
  for (const font of [14, 20]) for (const dark of [true, false]) {
    const id = [host, font, dark ? 'dark' : 'light'].join('-');
    test(id + ' file picker virtualizes 12000 paths and closes before the dialog', async ({ page }, info) => {
      await openGit(page, { ...normal, host, dark, font }, 'largeGit&workflows');
      await page.locator('.git-file-file .git-file-button').first().click();
      const diff = dialog(page);
      const picker = await openPicker(page);
      await page.keyboard.press('Escape');
      await expect(picker).toHaveCount(0);
      await expect(diff).toBeVisible();
      await button(diff, '改动文件').click();
      await picker.hover();
      await page.mouse.wheel(0, 1_000_000);
      const last = picker.getByRole('button', { name: 'src/generated/file-11999.ts' });
      await expect(last).toBeInViewport();
      expect(await picker.getByRole('button').count()).toBeLessThan(30);
      await shot(page, info, 'last-file');
      await last.click();
      await expect(diff.locator('.git-diff-name')).toHaveAttribute('title', 'src/generated/file-11999.ts');
      await page.keyboard.press('Escape');
      await expect(diff).toBeHidden();
    });
  }
}

async function swipeList(page: Page, list: Locator) {
  const session = await page.context().newCDPSession(page);
  try {
    const bounds = (await list.boundingBox())!;
    const x = bounds.x + bounds.width / 2;
    for (let attempt = 0; attempt < 10; attempt++) {
      const top = await list.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop < 1 ? -1 : el.scrollTop);
      if (top < 0) break;
      for (let i = 0; i < 9; i++) {
        const y = bounds.y + bounds.height * (.9 - i / 10);
        await session.send('Input.dispatchTouchEvent', {
          type: i ? 'touchMove' : 'touchStart', touchPoints: [{ x, y }],
        });
      }
      // Rest the finger before releasing so the next tap selects a file instead of stopping a fling.
      await page.waitForTimeout(150);
      await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await expect.poll(() => list.evaluate(el => el.scrollTop)).toBeGreaterThan(top);
    }
  } finally { await session.detach(); }
}

async function verifyLocales(page: Page, info: TestInfo) {
  const diff = dialog(page);
  for (const lang of ['zh', 'en', 'ja', 'ru']) {
    await page.evaluate(value => {
      const key = 'codex-switch.web.language.v1';
      localStorage.setItem(key, value);
      window.dispatchEvent(new StorageEvent('storage', { key, newValue: value }));
    }, lang);
    const labels = { zh: '按词高亮', en: 'Highlight words', ja: '単語単位で強調', ru: /слов/i };
    await expect(diff.locator('.git-diff-choice').last()).toHaveAccessibleName(labels[lang as keyof typeof labels]);
    await shot(page, info, lang);
    const header = await diff.evaluate(node => {
      const rect = (selector: string) => node.querySelector(selector)!.getBoundingClientRect();
      return { text: rect('.git-diff-name strong').width, edge: rect('.git-diff-name').right,
        controls: rect('.git-diff-file-controls').left, bottom: rect('.git-diff-actions').bottom };
    });
    expect(header.text).toBeGreaterThan(20);
    expect(header.edge).toBeLessThanOrEqual(header.controls + 1);
    expect(header.bottom).toBeLessThanOrEqual(page.viewportSize()!.height + 1);
  }
}

test.describe('phone comparison', () => {
  test.use({ hasTouch: true, isMobile: true });
  for (const font of [14, 18]) for (const dark of [false, true]) {
    test('phone-' + font + (dark ? '-dark' : '-light'), async ({ page }, info) => {
      await openGit(page, { host: 'web', dark, font, width: 393, height: 848 });
      await check(page, '选择 ' + file).tap();
      await button(page, 'AI 生成').tap();
      await fileButton(page).tap();
      const diff = dialog(page);
      await expect(button(diff, '折叠未修改的行')).toBeVisible();
      await expect(diff.locator('[data-side="unified"]')).toBeVisible();
      await shot(page, info, 'unified');
      await check(diff, '选择第 1 处改动').tap();
      await expect(diff).toContainText('已选 2 行');
      await button(diff, '下一处改动').tap();
      await expect(diff.locator('.git-diff-position')).toHaveText('2 / 4');
      await shot(page, info, 'selected');
      await choose(page, '统一', '并排');
      await expect(diff.locator('.git-diff-pane')).toHaveCount(2);
      await shot(page, info, 'split');
      const picker = await openPicker(page);
      await expect.poll(() => picker.evaluate(el => el.scrollHeight - el.clientHeight)).toBe(0);
      await shot(page, info, 'picker');
      await page.keyboard.press('Escape');
      await expect(page.locator('.git-diff-file-list:visible')).toHaveCount(0);
      await diff.locator('.ant-modal-close').tap();
      await expect(check(page, '选择 ' + file)).toBeChecked();
      await expect(page.getByRole('textbox', { name: '提交说明', exact: true })).toHaveValue('feat: 更新 ' + file);
      await shot(page, info, 'returned');
      await savedFile(page, info);
    });
  }

  for (const font of [14, 18]) for (const dark of [true, false]) {
    test('picker-' + font + (dark ? '-dark' : '-light'), async ({ page }, info) => {
      await openGit(page, { host: 'web', dark, font, width: 393, height: 848 }, 'workflows&gitReference&longPicker');
      await fileButton(page).tap();
      const picker = await openPicker(page);
      await expect.poll(() => picker.evaluate(el => el.scrollHeight - el.clientHeight)).toBeGreaterThan(0);
      await swipeList(page, picker);
      const path = 'src/generated/item-23.ts';
      const last = button(picker, path);
      await expect(last).toBeInViewport({ ratio: .95 });
      await shot(page, info, 'last-file');
      await last.tap();
      await expect(dialog(page).locator('.git-diff-name')).toHaveAttribute('title', path);
      await dialog(page).locator('.ant-modal-close').tap();
      await expect(fileButton(page)).toBeVisible();
    });
  }

  test('smallest phone at maximum font supports all four languages', async ({ page }, info) => {
    await openGit(page, { host: 'web', dark: false, font: 24, width: 320, height: 640 });
    await fileButton(page).tap();
    await verifyLocales(page, info);
  });
});

async function savedFile(page: Page, info: TestInfo) {
  await page.getByRole('tab', { name: '贮藏', exact: true }).click();
  const file = button(page, '查看 src/app.ts');
  await file.click();
  const diff = dialog(page);
  await expect(diff.locator('.git-diff-content')).toContainText('ready: true');
  await expect(diff.locator('.git-diff-headings')).toContainText('navigation draft');
  await expect(button(diff, '复制 diff')).toBeEnabled();
  await expect(button(diff, '保存补丁')).toBeEnabled();
  await expect(button(diff, '跳到源码')).toHaveCount(0);
  await shot(page, info, 'stash');
  const download = page.waitForEvent('download');
  await button(diff, '保存补丁').click();
  const patch = await download;
  expect(patch.suggestedFilename()).toBe('changes.patch');
  const chunks: Buffer[] = [];
  for await (const part of await patch.createReadStream()) chunks.push(part);
  expect(Buffer.concat(chunks).toString()).toContain('+  ready: true,');
  await diff.locator('.ant-modal-close').click();
  await expect(diff).toBeHidden();
  await expect(file).toBeVisible();
}

for (const host of ['local', 'remote', 'web'] as const) {
  test(host + ' saved changes open in a read-only diff with the patch download', async ({ page }, info) => {
    await openGit(page, { ...normal, host, dark: host !== 'web' });
    await savedFile(page, info);
  });
}
