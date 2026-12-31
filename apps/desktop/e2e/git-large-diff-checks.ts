import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';
import { gitSample, shortLines } from './git-diff-sample';
import { mobileDiffSample } from './git-mobile-diff-fixture';
import { mobileDiffJourney } from '../../../shared/testing/gitMobileDiffJourney.mts';

type Host = 'local' | 'remote' | 'web';
type Sample = ReturnType<typeof gitSample>;
type Measurement = { rows: number; tasks: number[]; expandMs: number; jumpMs: number };
type Monitored = Window & { finishDiffMeasurement?: () => Measurement };
const path = 'config/env.config.js';
const button = (root: Page | Locator, name: string) => root.getByRole('button', { name, exact: true });
const side = (diff: Locator, name: string) => diff.locator('[data-side="' + name + '"]');
const line = (pane: Locator, n: number) => pane.locator('[data-line="' + n + '"]');

function longFile(count: number) {
  const old = shortLines(count - 1);
  const tail = count - 24;
  old[9] = 'const first = 1;';
  old[tail - 2] = 'const last = 2;';
  old[old.length - 1] = '// end of file';
  const next = old.slice();
  next.splice(9, 1, 'const first = 10;', 'const extra = true;');
  next[tail - 1] = 'const last = 22; // ' + 'wrapping source text '.repeat(6);
  const sample = gitSample(old, next);
  return { sample, tail, offset: sample.patch.split('\n').indexOf('+' + next[tail - 1]) };
}

async function open(page: Page, url: string, host: Host, { sample, flags }: { sample: Sample; flags: string }) {
  await page.addInitScript(value => { Object.assign(window, { gitDiffSample: value }); }, sample);
  await page.route(/^https:\/\/fonts\.(googleapis|gstatic)\.com\//, route => route.abort());
  await page.goto(url + '?workflows&gitReference&mode=' + host + '&' + flags);
  if (host === 'web') {
    await button(page, '打开工具').click();
    await button(page, 'Git').click();
  } else await button(page, '打开 Git').click();
  await button(page, '查看 ' + path).click();
  const dialog = page.locator('.git-diff-modal');
  await expect(dialog).toHaveCSS('transform', 'none');
  return dialog;
}

async function capture(page: Page, info: TestInfo, state: string) {
  await page.mouse.move(1, 1);
  await page.screenshot({ path: info.outputPath(info.title.split(' ')[0] + '-' + state + '.png'),
    animations: 'disabled', caret: 'initial' });
}

async function measure(page: Page, tail: number) {
  await page.evaluate(line => {
    const container = document.querySelector('.git-diff-content')!;
    const start = performance.now();
    let click = 0;
    let key = 0;
    let expandMs = 0;
    let jumpMs = 0;
    window.addEventListener('click', () => { click = performance.now(); }, { capture: true, once: true });
    window.addEventListener('keydown', () => { key = performance.now(); }, { capture: true, once: true });
    const tasks: number[] = [];
    const observer = new PerformanceObserver(list => {
      for (const task of list.getEntries()) if (task.startTime >= start) tasks.push(task.duration);
    });
    observer.observe({ type: 'longtask' });
    const count = () => container.querySelectorAll('.git-diff-line').length;
    let rows = count();
    const changes = new MutationObserver(() => {
      rows = Math.max(rows, count());
      if (!expandMs && click && !container.querySelector('[data-fold]')) expandMs = performance.now() - click;
      if (!jumpMs && key && container.querySelector('[data-line="' + line + '"]')) jumpMs = performance.now() - key;
    });
    changes.observe(container, { childList: true, subtree: true });
    (window as Monitored).finishDiffMeasurement = () => {
      observer.disconnect();
      changes.disconnect();
      return { rows, tasks, expandMs: Math.ceil(expandMs), jumpMs: Math.ceil(jumpMs) };
    };
  }, tail);
}

async function record(page: Page, info: TestInfo) {
  const result = await page.evaluate(async () => {
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    return (window as Monitored).finishDiffMeasurement!();
  });
  const body = JSON.stringify(result);
  await info.attach('expanded rows and main-thread long tasks', { contentType: 'application/json', body });
  console.log(info.title, body);
  expect(result.rows).toBeLessThan(180);
  expect(result.expandMs).toBeGreaterThan(0);
  expect(result.jumpMs).toBeGreaterThan(0);
}

async function verifyTail(page: Page, diff: Locator, n: number, info: TestInfo) {
  const left = side(diff, 'left');
  const right = side(diff, 'right');
  await expect(diff.locator('.git-diff-position')).toHaveText('1 / 2');
  await measure(page, n);
  await button(diff.locator('.git-diff-toolbar'), '展开未修改的行').click();
  await expect(button(diff, '折叠未修改的行')).toBeVisible();
  await page.keyboard.press('F7');
  await expect(line(left, n - 1)).toBeInViewport();
  await expect(line(right, n)).toBeInViewport();
  await expect(diff.locator('.git-diff-bridge path[data-current=true]')).toHaveAttribute('data-tone', 'modified');
  await record(page, info);
  await expect(line(right, 1)).toHaveCount(0);
  await expect(line(right, n).locator('.hljs-number mark')).toHaveText('22');
  await line(right, n).getByRole('checkbox').check();
  await page.keyboard.press('Shift+F7');
  await expect(line(right, 10)).toBeInViewport();
  await expect(line(right, n)).toHaveCount(0);
  await page.keyboard.press('F7');
  await expect(line(right, n).getByRole('checkbox')).toBeChecked();
  await capture(page, info, 'tail-selected');
  await button(diff, '自动换行').click();
  await expect.poll(() => line(right, n).evaluate(row =>
    row.clientHeight / parseFloat(getComputedStyle(row).lineHeight))).toBeGreaterThan(1.5);
  await expect(line(right, n)).toBeInViewport();
  await expect(line(left, n - 1)).toBeInViewport();
  await capture(page, info, 'wrapped');
}

async function checkScroll(page: Page, diff: Locator, count: number) {
  const left = side(diff, 'left');
  const right = side(diff, 'right');
  const top = (pane: Locator) => pane.evaluate(node => node.scrollTop);
  await button(diff, '同步滚动').click();
  const y = await top(right);
  await left.hover();
  await page.mouse.wheel(0, -5000);
  await expect.poll(() => top(left)).toBeLessThan(y - 4000);
  expect(await top(right)).toBe(y);
  await button(diff, '同步滚动').click();
  await left.hover();
  await page.mouse.wheel(0, 6_000_000);
  await expect(line(left, count - 1)).toBeInViewport();
  await expect(line(right, count)).toBeInViewport();
  await expect(line(right, count)).toContainText('end of file');
  expect(await diff.locator('.git-diff-line').count()).toBeLessThan(180);
}

async function stage(page: Page, diff: Locator, offset: number) {
  expect(offset).toBeGreaterThan(0);
  await button(diff, '暂存所选行').click();
  await expect(diff).toBeHidden();
  expect(await page.locator('body').evaluate(el => JSON.parse(el.dataset.gitStagingPart!)))
    .toEqual({ digest: 'original', lines: [offset] });
}

async function checkIgnored(page: Page, info: TestInfo, host: Host, url: string) {
  const old = Array.from({ length: 250 }, (_, i) => 'const line' + (i + 1) + ' = true;');
  const next = old.slice();
  next[19] = 'const first = 1;';
  next[199] = 'const second = 2;';
  old.splice(130, 0, '');
  next.splice(8, 0, '');
  next.splice(206, 0, '  ');
  const sample = gitSample(old, next);
  const diff = await open(page, url, host, { sample, flags: 'font=14&noSource' });
  await button(diff, '保留空白').click();
  await page.getByRole('menuitem', { name: '忽略空白', exact: true }).click();
  await expect(diff.locator('.git-diff-position')).toHaveText('1 / 2');
  await button(diff.locator('.git-diff-toolbar'), '展开未修改的行').click();
  await expect(button(diff, '折叠未修改的行')).toBeVisible();
  await expect(diff.getByRole('alert')).toHaveCount(0);
  const left = side(diff, 'left');
  const right = side(diff, 'right');
  await expect(line(right, 21)).toContainText('first = 1');
  await expect(line(left, 20)).toContainText('line20');
  await capture(page, info, 'ignored-start');
  await page.keyboard.press('F7');
  await expect(line(right, 201)).toBeInViewport();
  await expect(line(left, 201)).toContainText('line200');
  await expect(line(right, 201)).toContainText('second = 2');
  await expect(diff.locator('.git-diff-actions')).toHaveCount(0);
  await capture(page, info, 'ignored-tail');
  await right.hover();
  await page.mouse.wheel(0, 20000);
  await expect(line(left, old.length)).toBeInViewport();
  await expect(line(right, next.length)).toBeInViewport();
}

async function phoneNumbers(page: Page, url: string, font: number, info: TestInfo) {
  const old = shortLines(10_100);
  const next = old.slice();
  next[9] = 'first';
  next[10_080] = 'last';
  old.splice(1, 0, '');
  const diff = await open(page, url, 'web', { sample: gitSample(old, next), flags: 'font=' + font });
  const pane = side(diff, 'unified');
  await button(diff, '保留空白').tap();
  await page.getByRole('menuitem', { name: '忽略空白', exact: true }).tap();
  await expect(diff.locator('.git-diff-position')).toHaveText('1 / 2');
  const change = line(pane, 10_081);
  const previous = line(pane, 10_080);
  const start = (row: Locator) => row.locator('code').evaluate(node => node.getBoundingClientRect().left);
  await button(diff, '下一处改动').tap();
  await expect(change).toBeInViewport();
  const folded = await start(previous);
  expect(await start(change)).toBeCloseTo(folded, 0);
  await capture(page, info, 'folded-numbers');
  await button(diff, '上一处改动').tap();
  await expect(line(pane, 10)).toBeInViewport();
  await button(diff.locator('.git-diff-toolbar'), '展开未修改的行').tap();
  await expect(button(diff, '折叠未修改的行')).toBeVisible();
  const onlyOld = pane.locator('[data-kind="context"]:not([data-line]) .git-diff-number').first();
  await expect(onlyOld).toHaveText('2');
  await expect(onlyOld).toBeInViewport();
  await capture(page, info, 'ignored-deletion');
  await button(diff, '下一处改动').tap();
  await expect(change).toBeInViewport();
  const numbers = previous.locator('.git-diff-number:visible');
  await expect(numbers).toHaveText(font === 14 ? ['10081', '10080'] : ['10080']);
  if (font === 14) {
    const [a, b] = await numbers.evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect()));
    expect(b.left - a.right).toBeGreaterThan(4);
  }
  expect(await start(change)).toBeCloseTo(folded, 0);
  expect(await start(previous)).toBeCloseTo(folded, 0);
  await capture(page, info, 'long-numbers');
}

function phoneCheck(url: string) {
  test.describe('expanded phone comparison', () => {
    test.use({ hasTouch: true, isMobile: true, viewport: { width: 393, height: 848 } });
    for (const font of [14, 18]) {
      test('phone-' + font + ' preserves old-only rows and legible long line numbers', async ({ page }, info) => {
        await phoneNumbers(page, url, font, info);
      });
    }
    for (const font of [14, 18]) for (const dark of [true, false]) {
      const prefix = 'phone-' + (dark ? 'dark' : 'light') + '-' + font;
      test(prefix + ' ignores blank lines and stages a 100k-line comparison', async ({ page }, info) => {
        const sample = { ...mobileDiffSample(), lines: 100_000 };
        const diff = await open(page, url, 'web', { sample, flags: 'font=' + font + (dark ? '&dark' : '') });
        await mobileDiffJourney({
          page, diff, prefix, tap: row => row.tap(), shot: state => capture(page, info, state),
        });
        const staged = await page.locator('body').evaluate(el => JSON.parse(el.dataset.gitStagingPart!));
        expect(staged).toEqual({ digest: 'original', lines: [32] });
      });
    }
    test('phone-50000 expands and stages at the end of a unified diff', async ({ page }, info) => {
      const { sample, tail, offset } = longFile(50_000);
      const diff = await open(page, url, 'web', { sample, flags: 'font=18' });
      const unified = side(diff, 'unified');
      await button(diff.locator('.git-diff-toolbar'), '展开未修改的行').tap();
      await button(diff, '下一处改动').tap();
      const row = line(unified, tail);
      await expect(row).toBeInViewport();
      expect(await unified.locator('.git-diff-line').count()).toBeLessThan(90);
      await row.getByRole('checkbox').tap();
      await expect(row.getByRole('checkbox')).toBeChecked();
      await capture(page, info, 'unified');
      await stage(page, diff, offset);
    });
  });
}

function insertionCheck(url: string) {
  test('local-insertion bounds a single ten-thousand-line block and preserves its last offset', async ({
    page,
  }, info) => {
    const sample = gitSample(['start', 'end'], ['start', ...shortLines(10_000), 'end']);
    const diff = await open(page, url, 'local', { sample, flags: 'font=14' });
    const right = side(diff, 'right');
    await expect(diff.locator('.git-diff-position')).toHaveText('1 / 1');
    await right.hover();
    await page.mouse.wheel(0, 500_000);
    const row = line(right, 10_001);
    await expect(row).toBeInViewport();
    await row.getByRole('checkbox').check();
    expect(await right.locator('.git-diff-line').count()).toBeLessThan(100);
    await capture(page, info, 'single-hunk');
    await stage(page, diff, sample.patch.split('\n').lastIndexOf(' end') - 1);
  });
}

async function checkDeletion(page: Page, info: TestInfo, host: Host, url: string) {
  const old = shortLines(99_501);
  old[99_450] = '// removed';
  old[99_451] = '// first surviving line';
  const next = old.slice();
  next.splice(99_450, 1);
  next.splice(7, 0, ...Array<string>(500).fill('inserted'));
  const sample = gitSample(old, next);
  const diff = await open(page, url, host, { sample, flags: 'font=14' });
  await button(diff.locator('.git-diff-toolbar'), '展开未修改的行').click();
  await page.keyboard.press('F7');
  await expect(line(side(diff, 'left'), 99_451)).toBeInViewport();
  await expect(line(side(diff, 'right'), 99_951)).toBeInViewport();
  await expect(diff.locator('.git-diff-bridge path[data-current=true]')).toHaveAttribute('data-tone', 'deleted');
  expect(await diff.locator('.git-diff-line').count()).toBeLessThan(180);
  await capture(page, info, 'boundary');
  await page.keyboard.press('F4');
  const editor = diff.getByRole('textbox', { name: path });
  await expect(editor).toBeFocused();
  const selected = await editor.evaluate((node: HTMLTextAreaElement) =>
    node.value.substring(node.selectionStart, node.selectionEnd));
  expect(selected).toBe('// first surviving line');
  await capture(page, info, 'edit');
}

export function largeDiffChecks(hosts: Host[], url: string) {
  if (hosts.includes('web')) phoneCheck(url);
  if (hosts.includes('local')) insertionCheck(url);
  for (const host of hosts) {
    test(host + '-deletion edits at the new boundary of a pure deletion after a large insertion', async ({
      page,
    }, info) => {
      await page.setViewportSize({ width: 1180, height: 825 });
      await checkDeletion(page, info, host, url);
    });
    for (const count of [10_000, 50_000, 100_000]) {
      const large = count >= 50_000;
      test(host + '-' + count + ' bounds expanded diff DOM and stages the exact F7 target', async ({ page }, info) => {
        await page.setViewportSize({ width: large ? 1280 : 940, height: 870 });
        const { sample, tail, offset } = longFile(count);
        const flags = large ? 'font=14&dark' : 'font=20';
        const diff = await open(page, url, host, { sample, flags });
        await verifyTail(page, diff, tail, info);
        await checkScroll(page, diff, count);
        await page.keyboard.press('F4');
        const editor = diff.getByRole('textbox', { name: path });
        await expect(editor).toBeFocused();
        const selection = await editor.evaluate((node: HTMLTextAreaElement) => {
          const text = node.value.substring(node.selectionStart, node.selectionEnd);
          const pitch = parseFloat(getComputedStyle(node).lineHeight);
          const lines = node.value.split('\n');
          const fromEnd = lines.length - lines.findIndex(line => line === text);
          const visibleFromEnd = node.scrollHeight - node.scrollTop;
          return { text, inView: visibleFromEnd >= fromEnd * pitch
            && visibleFromEnd < node.clientHeight + (fromEnd - 1) * pitch };
        });
        expect(selection.text).toContain('last = 22');
        expect(selection.inView).toBe(true);
        await expect(editor).not.toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
        await capture(page, info, 'editor');
        await button(diff, '返回差异').click();
        await stage(page, diff, offset);
      });
    }
    test(host + '-filtered expands ignored blank lines without losing coordinates', async ({ page }, info) => {
      await checkIgnored(page, info, host, url);
    });
  }
}
