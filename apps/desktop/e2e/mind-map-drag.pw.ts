import { expect, test, webkit, type Locator, type Page } from '@playwright/test';
import { closeLibraryFile } from './library-navigation';
import { cloudStorage, editor, enter, importLaunchPlan, preferences, pressAndHold, screenshot, startDesktop,
  startWeb } from './mind-map-support';

type Point = { x: number; y: number };
const release = ['确认目标', '拆解方案', '联调测试', '上线复盘'];
const main = '.me-main > .me-wrapper:not(.floating, .summary-child) > .me-parent > .me-tpc';
const free = '.floating > .me-parent > .me-tpc';

async function center(topic: Locator) {
  await expect(topic).toBeInViewport();
  const { x, y, width, height } = (await topic.boundingBox())!;
  return { x: x + width / 2, y: y + height / 2 };
}

async function begin(page: Page, topic: Locator, touch = false) {
  const start = await center(topic);
  if (touch) {
    const session = await page.context().newCDPSession(page);
    await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [start] });
    return {
      move: (point: Point) => session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [point] }),
      end: async (cancel = false) => {
        await session.send('Input.dispatchTouchEvent', { type: cancel ? 'touchCancel' : 'touchEnd', touchPoints: [] });
        await session.detach();
      },
    };
  }
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  return {
    move: (point: Point) => page.mouse.move(point.x, point.y, { steps: 5 }),
    end: async (cancel = false) => {
      if (cancel) await page.keyboard.press('Escape');
      await page.mouse.up();
    },
  };
}

async function importPlan(page: Page) {
  const map = editor(page);
  await importLaunchPlan(page);
  await expect(map.locator(main + ' > .text')).toHaveText(release);
  if (await map.locator('#inspector-panel').isVisible()) await map.locator('#tabs [data-action=close]').click();
  await map.locator('#fit').click();
}

async function detach(page: Page, label: string, touch: boolean) {
  const map = editor(page);
  const canvas = (await map.locator('#canvas').boundingBox())!;
  const blank = { x: canvas.x + canvas.width * .43, y: canvas.y + canvas.height * .78 };
  const drag = await begin(page, map.locator(main).last(), touch);
  await drag.move(blank);
  await expect(map.locator('.branch-ghost')).toContainText('上线复盘');
  await expect(map.locator('.drag-origin.me-wrapper .text')).toHaveText(['上线复盘', '发布说明', '收集反馈']);
  await expect(map.locator('.branch-drop')).toHaveCount(0);
  if (label === 'drag-local-light') await screenshot(page, label + '-dragging');
  await drag.end();
  await expect(map.locator('.floating .text')).toHaveText(['上线复盘', '发布说明', '收集反馈']);
  await expect(map.locator('.lines > path')).toHaveCount(11);
  await screenshot(page, label + '-detached');
  const from = await center(map.locator(free));
  expect(Math.abs(from.x - blank.x)).toBeLessThan(2);
  expect(Math.abs(from.y - blank.y)).toBeLessThan(2);
  const move = await begin(page, map.locator(free), touch);
  await move.move({ x: from.x - 50, y: from.y - 40 });
  await move.end();
  await expect(map.locator(free)).toHaveCount(1);
  const to = await center(map.locator(free));
  expect(Math.abs(to.x - from.x + 50)).toBeLessThan(2);
  expect(Math.abs(to.y - from.y + 40)).toBeLessThan(2);
}

async function rejoin(page: Page, label: string, touch: boolean) {
  const map = editor(page);
  const topics = map.locator(main);
  const [first, second, third] = await Promise.all([0, 1, 2].map(i => center(topics.nth(i))));
  const height = (await topics.first().boundingBox())!.height;
  const x = (await topics.first().boundingBox())!.x - height * .55;
  const drag = await begin(page, map.locator(free), touch);
  const marker = map.locator('.branch-drop rect');
  try {
    const gaps = [[third.y, third.y + height * 2], [second.y, third.y],
      [first.y - height * 2, first.y], [first.y, second.y]];
    for (const [i, [top, bottom]] of gaps.entries()) {
      const y = (top + bottom) / 2;
      await drag.move({ x, y });
      await expect(marker).toBeVisible();
      const position = await center(marker);
      expect(position.y).toBeGreaterThan(top + height / 2);
      expect(position.y).toBeLessThan(bottom - height / 2);
      if (label === 'drag-local-light' && i < 3) await screenshot(page, label + '-slot-' + i);
    }
    const ghost = (await map.locator('.branch-ghost').boundingBox())!;
    expect(ghost.height).toBeLessThanOrEqual(height + 2);
    await expect(map.locator('.branch-drop path')).toHaveCount(1);
    await expect(map.locator('.drop-parent')).toHaveCount(0);
    await screenshot(page, label + '-preview');
  } finally { await drag.end(); }
  await expect(map.locator(free + ',.branch-drop,.branch-ghost,.drag-origin')).toHaveCount(0);
  await expect(map.locator(main + ' > .text')).toHaveText(['确认目标', '上线复盘', '拆解方案', '联调测试']);
  await expect(map.locator('.me-main > .me-wrapper').nth(1).locator('.me-children .text'))
    .toHaveText(['发布说明', '收集反馈']);
  await expect(topics.nth(1)).toHaveClass(/selected/);
  await expect(map.locator('.lines > path')).toHaveCount(12);
  await screenshot(page, label + '-rejoined');
}

for (const mode of ['local', 'remote', 'web', 'phone'] as const) {
  const touch = mode === 'phone';
  for (const dark of [false, true]) {
    const label = 'drag-' + mode + (dark ? '-dark' : '-light');
    const viewport = touch ? { width: 393, height: 810 }
      : dark ? { width: 1000, height: 780 } : { width: 1440, height: 940 };
    test.describe(label, () => {
      test.use({ viewport, hasTouch: touch, isMobile: touch });
      test('floats a branch and previews each slot before reinserting it with its children', async ({ page }) => {
        const errors: string[] = [];
        page.on('pageerror', error => errors.push(error.message));
        await preferences(page, dark ? 18 : 14, dark);
        if (mode === 'remote') await startDesktop(page, cloudStorage(), () => ({}));
        if (mode === 'web' || touch) await startWeb(page);
        const map = await enter(page, mode);
        await importPlan(page);
        await detach(page, label, touch);
        await rejoin(page, label, touch);
        await map.locator('#undo').click();
        await expect(map.locator(free)).toHaveCount(1);
        await map.locator('#redo').click();
        await expect(map.locator(main).nth(1)).toHaveText('上线复盘');
        await closeLibraryFile(page);
        await page.locator('.mind-map-row').first().click();
        await expect(map.locator(main).nth(1)).toHaveText('上线复盘');
        await expect(map.locator(free)).toHaveCount(0);
        expect(errors).toEqual([]);
      });
    });
  }
}

async function blankPoint(page: Page) {
  const canvas = (await editor(page).locator('#canvas').boundingBox())!;
  return { x: canvas.x + canvas.width * .4, y: canvas.y + canvas.height * .8 };
}

async function moveTo(page: Page, topic: Locator, point: Point) {
  const drag = await begin(page, topic);
  await drag.move(point);
  await drag.end();
}

async function example(page: Page, layout: string) {
  await preferences(page, 14, false);
  const map = await enter(page, 'local');
  await map.locator('#templates [data-layout=' + layout + ']').click();
  await expect(map.locator(main)).toHaveCount(4);
  await map.locator('#fit').click();
  return map;
}

if (process.env.MIND_MAP_WEBKIT) test('WebKit keeps the preview and the drop in sync on a phone', async () => {
  const browser = await webkit.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 393, height: 810 }, isMobile: true, hasTouch: true });
    await preferences(page, 14, false);
    await startWeb(page);
    await enter(page, 'phone');
    await importPlan(page);
    await detach(page, 'drag-webkit-light', false);
    await rejoin(page, 'drag-webkit-light', false);
  } finally { await browser.close(); }
});

test('inserts above the first and below the last left-facing branch at reduced zoom', async ({ page }) => {
  const map = await example(page, 'right');
  await map.locator('[name=direction]').selectOption('left');
  await map.locator('#zoomOut').click();
  await map.locator('#zoomOut').click();
  const topics = map.locator(main);
  await moveTo(page, topics.nth(1), await blankPoint(page));
  const first = await center(topics.first());
  const bounds = (await topics.first().boundingBox())!;
  const drag = await begin(page, map.locator(free));
  await drag.move({ x: first.x + bounds.width / 2 + bounds.height * .65, y: first.y - bounds.height });
  await expect(map.locator('.branch-drop[data-edge=before] rect')).toBeVisible();
  await screenshot(page, 'drag-local-left-first');
  await drag.end();
  await expect(topics.first()).toHaveText('分支主题 2');
  await moveTo(page, topics.first(), await blankPoint(page));
  const last = await center(topics.last());
  await moveTo(page, map.locator(free), { x: last.x, y: last.y + 33 });
  await expect(topics.last()).toHaveText('分支主题 2');
  await expect(map.locator('.lhs .me-tpc')).toHaveCount(4);
});

test('organization charts preview and commit the gap between columns', async ({ page }) => {
  const map = await example(page, 'down');
  const topics = map.locator(main);
  await moveTo(page, topics.last(), await blankPoint(page));
  const first = await center(topics.first()), second = await center(topics.nth(1));
  const height = (await topics.first().boundingBox())!.height;
  const drag = await begin(page, map.locator(free));
  await drag.move({ x: (first.x + second.x) / 2, y: first.y - height * 1.1 });
  const marker = await center(map.locator('.branch-drop rect'));
  expect(marker.x).toBeGreaterThan(first.x);
  expect(marker.x).toBeLessThan(second.x);
  await screenshot(page, 'drag-local-down-gap');
  await drag.end();
  await expect(topics.nth(1)).toHaveText('分支主题 4');
  await expect(topics).toHaveCount(4);
});

test('two-sided maps keep the chosen side and order across reloads', async ({ page }) => {
  const map = await example(page, 'both');
  await map.locator('#tabs [data-action=canvas]').click();
  await map.locator('[name=balance]').check();
  await moveTo(page, map.locator('.rhs .me-tpc').last(), await blankPoint(page));
  const left = map.locator('.lhs .me-tpc');
  const first = await center(left.first()), last = await center(left.last());
  await moveTo(page, map.locator(free), { x: first.x, y: (first.y + last.y) / 2 });
  const order = ['分支主题 1', '分支主题 4', '分支主题 3'];
  await expect(left).toHaveText(order);
  await screenshot(page, 'drag-local-both-left');
  await enter(page, 'local');
  await expect(left).toHaveText(order);
  await expect(map.locator('.rhs .me-tpc')).toHaveText('分支主题 2');
});

test('cancels, rejects cycles and distinguishes a nested sibling from a child', async ({ page }) => {
  await preferences(page, 14, false);
  const map = await enter(page, 'local');
  await importPlan(page);
  const topics = map.locator(main);
  const children = map.locator('.me-main > .me-wrapper').first().locator('.me-children .text');
  await moveTo(page, topics.first(), await center(children.last()));
  await expect(topics).toHaveCount(4);
  await moveTo(page, topics.last(), await blankPoint(page));
  const first = await center(children.first()), last = await center(children.last());
  const gap = { x: first.x, y: (first.y + last.y) / 2 };
  const cancel = await begin(page, map.locator(free));
  await cancel.move(gap);
  await expect(map.locator('.branch-drop')).toBeVisible();
  await cancel.end(true);
  await expect(map.locator('.branch-drop,.branch-ghost,.drag-origin')).toHaveCount(0);
  await expect(map.locator(free)).toBeVisible();
  await moveTo(page, map.locator(free), gap);
  await expect(children).toHaveText(['用户访谈', '上线复盘', '发布说明', '收集反馈', '验收标准']);
  await screenshot(page, 'drag-local-nested');
  await map.locator('#undo').click();
  const attach = await begin(page, map.locator(free));
  await attach.move(await center(topics.first()));
  await expect(map.locator('.drop-parent')).toHaveText('确认目标');
  await screenshot(page, 'drag-local-child-preview');
  await attach.end();
  await expect(children).toHaveText(['用户访谈', '验收标准', '上线复盘', '发布说明', '收集反馈']);
});

test.describe('touch cancellation', () => {
  test.use({ viewport: { width: 393, height: 810 }, hasTouch: true, isMobile: true });
  test('hands a moving branch over to pinch zoom without detaching it', async ({ page }) => {
    await preferences(page, 14, false);
    await startWeb(page);
    const map = await enter(page, 'phone');
    await importPlan(page);
    const start = await center(map.locator(main).last());
    const zoom = async () => parseInt(await map.locator('#zoom span').innerText(), 10);
    const initial = await zoom();
    const session = await page.context().newCDPSession(page);
    const anchor = { id: 1, x: start.x - 60, y: start.y + 60 };
    const second = (distance: number) => ({ id: 2, x: anchor.x, y: anchor.y - distance });
    const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', ...touchPoints: typeof anchor[]) =>
      session.send('Input.dispatchTouchEvent', { type, touchPoints });
    try {
      await send('touchStart', { id: 1, ...start });
      await send('touchMove', anchor);
      await expect(map.locator('.branch-ghost')).toBeVisible();
      await send('touchStart', anchor, second(90));
      await send('touchMove', anchor, second(135));
      await expect(map.locator('.branch-ghost,.drag-origin,.branch-drop')).toHaveCount(0);
    } finally {
      await send('touchEnd');
      await session.detach();
    }
    expect(Math.abs(await zoom() - initial * 1.5)).toBeLessThan(2);
    await expect(map.locator(main + ' > .text')).toHaveText(release);
    await expect(map.locator(free)).toHaveCount(0);
  });

  test('keeps a floating branch after reopening, touch cancellation and a stationary long press', async ({ page }) => {
    await preferences(page, 14, false);
    await startWeb(page);
    const map = await enter(page, 'phone');
    await importPlan(page);
    const drag = await begin(page, map.locator(main).last(), true);
    await drag.move(await blankPoint(page));
    await drag.end();
    await expect(map.locator(free)).toBeVisible();
    await map.locator('#back').click();
    await page.locator('.mind-map-row').first().click();
    await expect(map.locator('.floating .text')).toHaveText(['上线复盘', '发布说明', '收集反馈']);
    const before = await center(map.locator(free));
    const cancel = await begin(page, map.locator(free), true);
    await cancel.move(await center(map.locator(main).first()));
    await expect(map.locator('.drop-parent')).toBeVisible();
    await cancel.end(true);
    await expect(map.locator('.drop-parent,.branch-ghost,.drag-origin')).toHaveCount(0);
    expect(await center(map.locator(free))).toEqual(before);
    await pressAndHold(page, map.locator(free));
    await expect(map.locator('#menu [data-action=add]')).toBeVisible();
    await expect(map.locator('.branch-ghost')).toHaveCount(0);
  });
});
