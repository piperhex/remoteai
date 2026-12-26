import { devices, expect, test, webkit, type Page } from '@playwright/test';
import {
  capture, create, Directory, expectNoteInsets, frame, startNotes, switchMode, title, visit, type Mode,
} from './notes-support';

const divider = (page: Page) => frame(page).getByRole('separator', { name: '调整编辑区域大小' });
const source = (page: Page) => frame(page).locator('.vditor-sv');
const preview = (page: Page) => frame(page).locator('.vditor-preview');
const markdown = [
  '## 湖畔散步', '', '周六早上==九点==在**南门**集合。', '',
  '| 时间 | 地点 |', '| ---- | ---- |', '| 09:30 | 荷花池 |', '| 11:00 | 咖啡馆 |', '',
  '### 随身物品', '', '- [x] 相机和备用电池', '- [ ] 水和野餐垫', '', '> 沿湖边小路走到西门。', '',
].join('\n');

async function setup(page: Page, mode: Mode, dark: boolean) {
  const cloud = new Directory();
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await startNotes(page, { mode, dark, size: dark ? 18 : 14, cloud });
  await visit(page, mode);
  await create(page);
  await expect(divider(page)).toBeHidden();
  await switchMode(page, 'sv', mode === 'phone');
  await expect(divider(page)).toHaveAttribute('aria-orientation', mode === 'phone' ? 'horizontal' : 'vertical');
  const next = cloud.puts.length + 1;
  await source(page).fill(markdown);
  await source(page).press('Control+s');
  await source(page).press('Control+Home');
  await expect(page.locator('.notes-status')).toContainText('版本 ' + next);
  await expect(preview(page).locator('mark')).toHaveText('九点');
  await expectRatio(page, 0.5);
  return { cloud, next, errors };
}

async function dimensions(page: Page) {
  return divider(page).evaluate(el => {
    const parent = el.parentElement!;
    const source = parent.querySelector('.vditor-sv')!.getBoundingClientRect();
    const preview = parent.querySelector('.vditor-preview')!.getBoundingClientRect();
    const axis = el.getAttribute('aria-orientation') === 'horizontal' ? 'height' : 'width';
    const size = source[axis] + preview[axis];
    return { size, ratio: source[axis] / size, source: source[axis], preview: preview[axis],
      gap: parent.getBoundingClientRect()[axis] - size - el.getBoundingClientRect()[axis] };
  });
}

async function expectRatio(page: Page, expected: number) {
  await expect.poll(async () => (await dimensions(page)).ratio).toBeCloseTo(expected, 2);
  expect(Math.abs((await dimensions(page)).gap)).toBeLessThan(1);
  await expect(divider(page)).toHaveAttribute('aria-valuenow', String(Math.round(expected * 100)));
}

async function dragMouse(page: Page, offset: number, cancel = false, screenshot?: string) {
  const { x, y, width, height } = (await divider(page).boundingBox())!;
  const center = x + width / 2;
  await page.mouse.move(center, y + height / 2);
  await page.mouse.down();
  await page.mouse.move(center + offset, y + height / 2, { steps: 8 });
  if (screenshot) await capture(page, screenshot);
  if (cancel) await page.keyboard.press('Escape');
  await page.mouse.up();
  await expect(divider(page)).not.toHaveAttribute('data-dragging');
}

async function dragTouch(page: Page, offset: number, cancel = false, screenshot?: string) {
  const { x, y, width, height } = (await divider(page).boundingBox())!;
  const session = await page.context().newCDPSession(page);
  const point = (delta: number) => [{ x: x + width / 2, y: y + height / 2 + delta }];
  try {
    await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: point(0) });
    for (let i = 1; i <= 8; i++) {
      await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: point(offset * i / 8) });
    }
    await expect(divider(page)).toHaveAttribute('data-dragging');
    if (screenshot) await capture(page, screenshot);
    await session.send('Input.dispatchTouchEvent', { type: cancel ? 'touchCancel' : 'touchEnd', touchPoints: [] });
    await expect(divider(page)).not.toHaveAttribute('data-dragging');
  } finally { await session.detach(); }
}

async function checkLimits(page: Page, phone: boolean, label: string) {
  const viewport = page.viewportSize()!;
  const bar = divider(page);
  await expect(preview(page).locator('mark')).toHaveText('九点');
  await source(page).press('Control+Home');
  await expect(source(page)).toHaveJSProperty('selectionStart', 0);
  await expect(source(page)).toHaveJSProperty('scrollTop', 0);
  await expect(preview(page).locator('h2')).toBeInViewport();
  await bar.press('Home');
  await expect.poll(async () => (await dimensions(page)).ratio).toBeLessThan(.25);
  const min = (await dimensions(page)).ratio;
  await bar.press('End');
  await expectRatio(page, 1 - min);
  await page.setViewportSize(phone ? { width: 320, height: 462 } : { width: 994, height: 732 });
  await expect.poll(async () => (await dimensions(page)).ratio).toBeLessThan(1 - min - .03);
  const bounds = await dimensions(page);
  expect(bounds.preview).toBeGreaterThanOrEqual(Math.min(phone ? 96 : 160, bounds.size * .35) - 1);
  await expect(preview(page).locator('h2')).toBeInViewport();
  await capture(page, label + '-narrow');
  await page.setViewportSize(viewport);
  await expectRatio(page, 1 - min);
  await bar.press('Enter');
  await bar.press(phone ? 'ArrowDown' : 'ArrowRight');
  await expectRatio(page, .55);
  await bar.press(phone ? 'ArrowUp' : 'ArrowLeft');
  await expectRatio(page, .5);
}

async function reset(page: Page, phone: boolean) {
  const bar = divider(page);
  if (phone) {
    const { x, y, width, height } = (await bar.boundingBox())!;
    for (let i = 0; i < 2; i++) await page.touchscreen.tap(x + width / 2, y + height / 2);
  } else await bar.dblclick();
  await expectRatio(page, .5);
}

async function checkDrag(page: Page, phone: boolean, label: string) {
  const drag = phone ? dragTouch : dragMouse;
  const { size } = await dimensions(page);
  const offset = Math.round(size * .16);
  if (!phone) {
    await title(page).focus();
    await dragMouse(page, offset, true);
    await expectRatio(page, .5);
  }
  const selection = () => source(page).evaluate((el: HTMLTextAreaElement) => [el.selectionStart, el.selectionEnd]);
  await source(page).evaluate((el: HTMLTextAreaElement) => {
    el.focus();
    el.setSelectionRange(3, 7);
  });
  const preference = () => page.evaluate(key => localStorage.getItem('remoteai:notes:source-' + key),
    phone ? 'height' : 'width');
  await drag(page, offset, true);
  await expectRatio(page, .5);
  expect(await preference()).toBeNull();
  await drag(page, -offset, false, label + '-dragging');
  await expectRatio(page, .5 - offset / size);
  await expect.poll(async () => Number(await preference())).toBeCloseTo(.5 - offset / size, 2);
  expect(await selection()).toEqual([3, 7]);
  await expect(source(page)).toBeFocused();
  await expect(source(page)).toHaveValue(markdown);
  await expectNoteInsets(page);
  await capture(page, label + '-preview');
  await reset(page, phone);
  await drag(page, offset);
  const ratio = .5 + offset / size;
  await expectRatio(page, ratio);
  await capture(page, label + '-source');
  return ratio;
}

test.use({ hasTouch: true });
for (const mode of ['local', 'remote', 'web', 'phone'] as const) for (const dark of [false, true]) {
  const phone = mode === 'phone';
  const label = 'split-' + mode + (dark ? '-dark' : '-light');
  test(label + ' resizes, cancels, resets and restores without editing', async ({ page }) => {
    await page.setViewportSize(phone ? { width: 393, height: 834 } : { width: 1440, height: 900 });
    const { cloud, next, errors } = await setup(page, mode, dark);
    await capture(page, label + '-equal');
    const ratio = await checkDrag(page, phone, label);
    await visit(page, mode);
    await expect(source(page)).toHaveValue(markdown);
    await expectRatio(page, ratio);
    await switchMode(page, 'wysiwyg', phone);
    await expect(divider(page)).toBeHidden();
    await switchMode(page, 'sv', phone);
    await expectRatio(page, ratio);
    await checkLimits(page, phone, label);
    await expect(preview(page).locator('mark')).toHaveText('九点');
    expect(cloud.puts).toHaveLength(next);
    expect(errors).toEqual([]);
  });
}

test('Web remembers different desktop and phone splits for the same note', async ({ page }) => {
  const desktop = page.viewportSize()!;
  const { cloud, next, errors } = await setup(page, 'web', false);
  const bar = divider(page);
  await bar.press('ArrowLeft');
  await expectRatio(page, .45);
  async function reopen(mode: 'phone' | 'web', ratio: number) {
    await page.setViewportSize(mode === 'phone' ? { width: 393, height: 834 } : desktop);
    await visit(page, mode);
    await expect(source(page)).toHaveValue(markdown);
    await expect(bar).toHaveAttribute('aria-orientation', mode === 'phone' ? 'horizontal' : 'vertical');
    await expectRatio(page, ratio);
  }
  await reopen('phone', .5);
  await bar.press('ArrowDown');
  await expectRatio(page, .55);
  await reopen('web', .45);
  await reopen('phone', .55);
  await page.evaluate(() => localStorage.setItem('remoteai:notes:source-width', 'invalid'));
  await reopen('web', .5);
  expect(cloud.puts).toHaveLength(next);
  expect(errors).toEqual([]);
});

for (const mode of ['local', 'phone'] as const) {
  test(mode + ' keeps the end of a long note visible while shrinking the source pane', async ({ page }) => {
    const phone = mode === 'phone';
    if (phone) await page.setViewportSize({ width: 393, height: 810 });
    await setup(page, mode, false);
    const content = Array.from({ length: 60 }, (_, i) =>
      '### 第 ' + (i + 1) + ' 站\n\n沿着湖边的步道前行，可以看到==荷花池==，栈桥和几处观景台。\n').join('\n');
    const input = source(page);
    await input.fill(content);
    await expect(preview(page).locator('h3')).toHaveCount(60);
    await input.press('Control+Home');
    await input.press('Control+End');
    const gap = () => input.evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight);
    const before = await gap();
    expect(await input.evaluate(el => el.scrollTop)).toBeGreaterThan(1000);
    if (phone) await dragTouch(page, -145);
    else await dragMouse(page, -270);
    await expect.poll(gap).toBeCloseTo(before, 0);
    expect(await input.evaluate((el: HTMLTextAreaElement) => el.selectionStart)).toBe(content.length);
    await expect(input).toHaveValue(content);
    await capture(page, 'split-' + mode + '-end');
  });
}

test('dragging keeps the preview cell tools aligned and both panes visible outside the frame', async ({ page }) => {
  await setup(page, 'web', false);
  const table = preview(page).locator('table');
  await table.locator('td').first().click();
  const tools = frame(page).getByRole('toolbar', { name: '表格操作' });
  await expect(tools).toBeVisible();
  await dragMouse(page, -140);
  const box = (await table.boundingBox())!;
  await expect.poll(async () => (await tools.boundingBox())?.x).toBeCloseTo(box.x, 0);
  expect((await tools.boundingBox())!.width).toBeCloseTo(box.width, 0);
  await capture(page, 'split-web-table');
  await dragMouse(page, -500);
  await page.mouse.move(1100, 560);
  expect((await dimensions(page)).source).toBeCloseTo(160, 0);
  await dragMouse(page, 880);
  expect((await dimensions(page)).preview).toBeCloseTo(160, 0);
  await expect(source(page)).toHaveValue(markdown);
});

if (process.env.NOTES_WEBKIT) test('WebKit phone supports vertical adjustment and double tap', async () => {
  const browser = await webkit.launch();
  try {
    const page = await browser.newPage({ ...devices['iPhone 13'], locale: 'zh-CN', deviceScaleFactor: 1 });
    const { errors } = await setup(page, 'phone', true);
    await divider(page).press('ArrowUp');
    await expectRatio(page, .45);
    await reset(page, true);
    await checkLimits(page, true, 'split-webkit-dark');
    await capture(page, 'split-webkit-dark-equal');
    expect(errors).toEqual([]);
  } finally { await browser.close(); }
});
