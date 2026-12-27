import { test, expect, type Page } from '@playwright/test';
import { dashboard, deviceBridge, layouts, relay, type Bridge, type Mode } from './android-display-host';
import { expression, expressionMatch, first, frame, longPress, openPanel, portraitReference, second,
  selectors, waitForPopup } from './android-display-checks';

test.skip(!process.env.REMOTEAI_ANDROID_SERIAL || first !== 'com.google.android.calculator' || !second,
  'Select a test Android device, Google Calculator and a second app.');

type Shot = (page: Page, state: string) => Promise<void>;
const menu = (page: Page, name: string) => page.getByRole('menuitem', { name, exact: true });
const ready = (page: Page) => page.locator('canvas[data-ready=true]');
const shotFor = (prefix: string): Shot => async (page, state) => {
  if (state === 'confirm') await waitForPopup(page.getByRole('dialog').locator('.ant-modal-content'));
  if (['menu', 'longpress', 'targets'].includes(state)) await waitForPopup(page.getByRole('menu').last());
  await page.screenshot({ path: '../../.artifacts/android-tabs/screens/' + prefix + '-' + state + '.png',
    animations: state === 'returning' ? 'allow' : 'disabled', caret: 'initial' });
};

async function openBoth(page: Page, shot: Shot) {
  const { search, row, tabs, canvas } = selectors(page);
  await expect(page.getByText('拖动标签到这里合并')).toBeVisible();
  await search.fill(first);
  await expect(row(first)).toBeVisible({ timeout: 25_000 });
  await shot(page, 'empty');
  await row(first).getByRole('button').first().click();
  await frame(page);
  await page.waitForTimeout(600);
  const bounds = (await canvas.boundingBox())!;
  await canvas.click({ position: { x: bounds.width * .125, y: bounds.height * .47 } });
  await expect.poll(async () => (await expression(canvas)).length).toBeLessThan(350);
  await canvas.press('7');
  const single = await portraitReference(canvas, 1);
  await canvas.press('3');
  const reference = await portraitReference(canvas);
  await search.fill(second);
  await row(second).getByRole('button').first().click();
  await expect(tabs).toHaveCount(2, { timeout: 18_000 });
  await search.clear();
  await frame(page);
  await page.waitForTimeout(500);
  await shot(page, 'two');
  return async (target: Page, checkKeys = false) => {
    await frame(target);
    // The digits can shift together by up to two source pixels on a new video
    // binding. Keep the overlap threshold and compare the entire expression.
    const score = () => expressionMatch(ready(target), reference, 2);
    const preserved = () => expect.poll(score,
      { message: 'Calculation 73 should survive renderer handoff', timeout: 8000 }).toBeGreaterThan(.84);
    await preserved();
    if (!checkKeys) return;
    // A stale preview would also show 73. Check both directions on the live canvas.
    await ready(target).press('Backspace');
    await expect.poll(() => expressionMatch(ready(target), single, 2),
      { message: 'Backspace should restore 7 in the merged tab' }).toBeGreaterThan(.84);
    expect(await score()).toBeLessThan(.65);
    await shot(target, 'merged-backspace');
    await target.keyboard.press('3');
    await preserved();
  };
}

async function touchReorder(page: Page, shot: Shot) {
  const { tabs } = selectors(page);
  const order = await tabs.allTextContents();
  const touch = await page.context().newCDPSession(page);
  try {
    for (const reverse of [true, false]) {
      const from = reverse ? tabs.last() : tabs.first();
      const to = reverse ? tabs.first() : tabs.last();
      await from.hover();
      const start = (await from.boundingBox())!;
      const end = (await to.boundingBox())!;
      const y = start.y + start.height / 2;
      await touch.send('Input.dispatchTouchEvent', { type: 'touchStart',
        touchPoints: [{ x: start.x + start.width / 2, y }] });
      if (reverse) {
        // Eight pixels starts sorting but is still within the context menu's touch tolerance.
        await touch.send('Input.dispatchTouchEvent', { type: 'touchMove',
          touchPoints: [{ x: start.x + start.width / 2 - 8, y }] });
        await expect(page.locator('[data-tab-id][data-tab-dragging]')).toHaveCount(1);
        await page.waitForTimeout(600);
        await expect(page.getByRole('menuitem')).toHaveCount(0);
      }
      await touch.send('Input.dispatchTouchEvent', { type: 'touchMove',
        touchPoints: [{ x: reverse ? end.x + 4 : end.x + end.width - 4, y }] });
      await expect(page.locator('[data-tab-displaced]')).toHaveCount(1);
      if (reverse) await shot(page, 'touch-drag');
      await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await expect.poll(() => tabs.allTextContents()).toEqual(reverse ? [...order].reverse() : order);
      await expect(page.getByRole('menuitem')).toHaveCount(0);
    }
  } finally { await touch.detach(); }
}

async function cancelReorder(page: Page, shot: Shot) {
  // Inspect the crossing during the return animation, even on a slow test machine.
  await page.evaluate(() => {
    window.addEventListener('keydown', () => {
      for (const tab of document.querySelectorAll('[data-tab-id]')) {
        for (const motion of tab.getAnimations()) {
          motion.pause();
          motion.currentTime = Number(motion.effect!.getTiming().duration) / 3;
        }
      }
    }, { capture: true, once: true });
  });
  await page.keyboard.press('Escape');
  await page.mouse.up();
  const strip = page.locator('[data-tab-id]');
  const returning = await strip.evaluateAll(([first, second]) => {
    const a = first.getBoundingClientRect(), b = second.getBoundingClientRect();
    const x = (Math.max(a.left, b.left) + Math.min(a.right, b.right)) / 2;
    const front = document.elementFromPoint(x, a.top + a.height / 2);
    return { crossed: x > a.left && x < a.right && x > b.left && x < b.right,
      onTop: first.contains(front), solid: getComputedStyle(first).backgroundColor !== 'rgba(0, 0, 0, 0)' };
  });
  await shot(page, 'returning');
  await strip.evaluateAll(tabs => tabs.forEach(tab => tab.getAnimations().forEach(motion => motion.play())));
  expect(returning).toEqual({ crossed: true, onTop: true, solid: true });
}

async function reorder(page: Page, shot: Shot) {
  const { tabs } = selectors(page);
  const labels = await tabs.allTextContents();
  await tabs.first().hover();
  const left = (await tabs.first().boundingBox())!;
  const right = (await tabs.last().boundingBox())!;
  const begin = async () => {
    await tabs.first().hover();
    await page.mouse.move(left.x + 12, left.y + 8);
    await page.mouse.down();
    // Holding the mouse before moving must not trigger a touch menu.
    await page.waitForTimeout(600);
    await expect(page.getByRole('menuitem')).toHaveCount(0);
    // The real tab must track the grab point even before its neighbor yields a slot.
    for (const delta of [15, 24]) {
      await page.mouse.move(left.x + 12 + delta, left.y + 8);
      await expect.poll(async () => (await tabs.first().boundingBox())!.x).toBeCloseTo(left.x + delta, 0);
    }
    expect(await tabs.allTextContents()).toEqual(labels);
    await shot(page, 'dragging');
    await page.mouse.move(right.x + right.width - 3, left.y + 8, { steps: 6 });
    await expect(page.getByLabel('松开以插入标签')).toBeVisible();
    await expect(page.locator('[data-tab-displaced]')).toHaveCount(1);
  };
  await begin();
  await shot(page, 'insert');
  await cancelReorder(page, shot);
  await expect(page.getByLabel('松开以插入标签')).toHaveCount(0);
  await expect.poll(async () => (await tabs.first().boundingBox())!.x).toBeCloseTo(left.x, 0);
  expect(await tabs.allTextContents()).toEqual(labels);
  await begin();
  await page.mouse.up();
  await expect.poll(() => tabs.allTextContents()).toEqual([...labels].reverse());
  await expect(tabs.last()).toHaveAttribute('aria-selected', 'true');
  await frame(page);
}

async function split(page: Page, shot: Shot) {
  const { tabs } = selectors(page);
  await tabs.last().click({ button: 'right' });
  const firstItem = menu(page, '移动到新窗口');
  await expect(firstItem).toBeVisible();
  const items = await page.getByRole('menuitem').allTextContents();
  await shot(page, 'menu');
  await page.keyboard.press('Escape');
  await expect(firstItem).toHaveCount(0);
  await longPress(page, tabs.last(), '移动到新窗口');
  expect(await page.getByRole('menuitem').allTextContents()).toEqual(items);
  await shot(page, 'longpress');
  const popup = page.waitForEvent('popup', { timeout: 12_000 });
  await firstItem.click();
  const guest = await popup;
  guest.setDefaultTimeout(12_000);
  guest.on('pageerror', error => console.error('Detached page', error.message));
  await expect(selectors(guest).tabs).toHaveCount(1, { timeout: 18_000 });
  await expect(tabs).toHaveCount(1);
  await frame(page);
  expect(await guest.evaluate(() => document.body.scrollWidth <= innerWidth)).toBe(true);
  await shot(guest, 'detached');
  await shot(page, 'remaining');
  return guest;
}

async function group(main: Page, guest: Page, shot: Shot) {
  const { tabs, search, row } = selectors(main);
  await tabs.first().click({ button: 'right' });
  await main.getByText('移动到其他窗口', { exact: true }).hover();
  const target = main.getByRole('menuitem', { name: /窗口 1 ·/ }).last();
  await expect(target).toBeVisible();
  await shot(main, 'targets');
  await target.click();
  await expect(selectors(guest).tabs).toHaveCount(2, { timeout: 18_000 });
  await expect(tabs).toHaveCount(0);
  await expect(main.getByText('拖动标签到这里合并')).toBeVisible();
  await shot(main, 'dock');
  await frame(guest);
  await shot(guest, 'grouped');
  await search.fill(first);
  await row(first).getByRole('button').first().click();
  await expect(selectors(guest).tabs.first()).toHaveAttribute('aria-selected', 'true');
  await expect(tabs).toHaveCount(0);
}

async function previewAcrossWindows(main: Page, guest: Page, shot: Shot) {
  const origin = (page: Page) => page.evaluate(() => {
    const frame = Math.max(0, (outerWidth - innerWidth) / 2);
    return { x: screenX + frame, y: screenY + Math.max(0, outerHeight - innerHeight - frame) };
  });
  const from = await origin(main);
  const to = await origin(guest);
  const source = selectors(main).tabs.first();
  const tab = (await source.boundingBox())!;
  const strip = (await guest.getByRole('tablist').boundingBox())!;
  const preview = guest.locator('[data-tab-dock-preview]');
  await main.mouse.move(tab.x + 12, tab.y + 10);
  await main.mouse.down();
  const move = (x: number) => main.mouse.move(to.x + strip.x + x - from.x, to.y + strip.y + 14 - from.y);
  await move(35);
  await expect(preview).toBeVisible();
  const start = (await preview.boundingBox())!;
  await move(55);
  await expect.poll(async () => (await preview.boundingBox())!.x).toBeCloseTo(start.x + 20, 0);
  await expect(guest.locator('[data-tab-displaced]')).toHaveCount(1);
  await move(24);
  await shot(guest, 'dock-preview');
  await main.keyboard.press('Escape');
  await main.mouse.up();
  await expect(preview).toHaveCount(0);
  await expect(selectors(main).tabs).toHaveCount(1);
  await expect(selectors(guest).tabs).toHaveCount(1);
}

async function fitsWindow(guest: Page) {
  await expect.poll(() => guest.evaluate(() => {
    const { scrollWidth, scrollHeight } = document.documentElement;
    return scrollWidth <= innerWidth && scrollHeight <= innerHeight;
  })).toBe(true);
  await expect(selectors(guest).button('关闭窗口')).toBeInViewport({ ratio: 1 });
}

async function narrow(guest: Page, shot: Shot) {
  const initial = guest.viewportSize() ?? await guest.evaluate(() => ({ width: innerWidth, height: innerHeight }));
  await guest.setViewportSize({ width: 390, height: 540 });
  await frame(guest);
  const strip = guest.getByRole('tablist');
  const tabs = selectors(guest).tabs;
  const order = await tabs.allTextContents();
  await expect(tabs.first()).toBeInViewport();
  await fitsWindow(guest);
  expect(await tabs.first().evaluate(node => getComputedStyle(node).caretColor)).toBe('rgba(0, 0, 0, 0)');
  await shot(guest, 'narrow');
  await guest.setViewportSize({ width: 290, height: 540 });
  await fitsWindow(guest);
  await expect.poll(() => strip.evaluate(node => node.scrollWidth - node.clientWidth)).toBeGreaterThan(2);
  const overflow = await strip.evaluate(node => node.scrollWidth - node.clientWidth);
  const x = () => strip.evaluate(node => node.scrollLeft);
  const left = (await tabs.first().boundingBox())!;
  const bounds = (await strip.boundingBox())!;
  await guest.mouse.move(left.x + 12, left.y + 8);
  await guest.mouse.down();
  await guest.mouse.move(bounds.x + bounds.width - 3, left.y + 8, { steps: 5 });
  await expect.poll(x).toBeGreaterThan(overflow - 2);
  await expect(guest.getByLabel('松开以插入标签')).toBeVisible();
  await fitsWindow(guest);
  await shot(guest, 'overflow');
  await guest.keyboard.press('Escape');
  await guest.mouse.up();
  await expect(guest.getByLabel('松开以插入标签')).toHaveCount(0);
  await guest.mouse.wheel(0, -1000);
  await expect.poll(x).toBeLessThan(1);
  expect(await tabs.allTextContents()).toEqual(order);
  console.log('Auto-panned and scrolled back by wheel. Overflow in CSS px:', overflow);
  await guest.setViewportSize(initial);
}

async function returnAll(main: Page, guest: Page, shot: Shot) {
  await selectors(main).button('返回发现').click();
  await expect(selectors(main).panel).toHaveCount(0);
  await selectors(guest).button('关闭窗口').click();
  const dialog = guest.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await shot(guest, 'confirm');
  await dialog.getByRole('button', { name: '移回主页面' }).click();
  await expect(selectors(main).tabs).toHaveCount(2, { timeout: 18_000 });
  await expect.poll(() => guest.isClosed()).toBe(true);
  await frame(main);
  await shot(main, 'merged');
}

async function exercise(page: Page, bridge: Bridge, shot: Shot) {
  const assertExpression = await openBoth(page, shot);
  const { sessions } = await bridge.state();
  const start = bridge.calls.length;
  await touchReorder(page, shot);
  await reorder(page, shot);
  await assertExpression(page);
  const guest = await split(page, shot);
  await assertExpression(guest);
  await previewAcrossWindows(page, guest, shot);
  await group(page, guest, shot);
  await assertExpression(guest);
  await narrow(guest, shot);
  await returnAll(page, guest, shot);
  await assertExpression(page, true);
  await selectors(page).button('更多操作').click();
  const statsOption = menu(page, '性能统计');
  await statsOption.click();
  await expect(statsOption).toBeHidden();
  await expect(selectors(page).panel).toContainText(/\d+ FPS/);
  await shot(page, 'fps');
  expect((await bridge.state()).sessions).toEqual(sessions);
  const lifecycle = ['open', 'restart', 'close', 'resize'];
  expect(bridge.calls.slice(start).filter(call => lifecycle.includes(call.action))).toEqual([]);
  console.log('Unchanged Android displays:', sessions.map(tab => tab.displayId));
}

for (const mode of ['local', 'remote', 'web'] as Mode[]) for (const layout of layouts) {
  const name = mode + '-' + layout.suffix;
  test(name + ' Android tabs can move while apps keep running', async ({ page, context }) => {
    test.setTimeout(160_000);
    page.setDefaultTimeout(15_000);
    const server = await relay(context);
    const bridge = deviceBridge();
    const shot = shotFor(name);
    try {
      await dashboard(page, bridge, server.endpoint, { mode, ...layout });
      await openPanel(page, mode);
      await exercise(page, bridge, shot);
    } catch (error) {
      bridge.report();
      for (const [index, item] of context.pages().entries()) {
        if (!item.isClosed() && !item.url().includes('/chat-harness')) {
          await shot(item, 'failure-' + index).catch(() => {});
        }
      }
      throw error;
    } finally {
      await page.close();
      await server.close();
      await bridge.close();
    }
  });
}
