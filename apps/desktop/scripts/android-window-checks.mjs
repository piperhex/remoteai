// Exercise real WebView2 windows without moving the workstation's physical mouse.
import { join } from 'node:path';
import { expect as baseExpect } from '@playwright/test';
import { dragFrom, expectAnchored, geometry, layout, moveTo, preview, reuseWindow }
  from './android-window-gestures.mjs';
import { expectSavedMode, restoreMaximized, verifyPlacement } from './android-window-placement.mjs';

const expect = baseExpect.configure({ timeout: 18_000 });
const tabs = page => page.getByRole('tab');
const canvas = page => page.locator('canvas[data-ready=true]');
const button = (page, name) => page.getByRole('button', { name, exact: true });
const invokeWindow = (page, method) =>
  page.evaluate(method => window.__TAURI_INTERNALS__.invoke('plugin:window|' + method), method);

async function shot(page, output, name) {
  await page.screenshot({ path: join(output, name + '.png'), animations: 'disabled', caret: 'initial' });
}

async function guest(main, id) {
  let page;
  await expect.poll(() => {
    page = main.context().pages().find(item => item.url().endsWith('#android-display/' + id));
    return !!page;
  }).toBe(true);
  page.setDefaultTimeout(20_000);
  page.on('pageerror', error => console.error('Detached:', error.message));
  return page;
}

export { byMenu as detachByMenu };
async function byMenu(main, index) {
  const previous = (await layout(main)).windows.map(w => w.id);
  const tab = tabs(main).nth(index);
  const name = await tab.getAttribute('aria-label');
  await tab.click({ button: 'right' });
  await main.getByRole('menuitem', { name: '移动到新窗口' }).click();
  await expect.poll(async () => (await layout(main)).windows.length).toBe(previous.length + 1);
  const added = (await layout(main)).windows.find(view => !previous.includes(view.id));
  const child = await guest(main, added.id);
  await expect(tabs(child)).toHaveCount(1);
  await expect(tabs(child)).toHaveAttribute('aria-label', name);
  await expect(canvas(child)).toBeVisible();
  return child;
}

async function reorder(main, output) {
  const a = await tabs(main).first().getAttribute('aria-label');
  const start = await dragFrom(main);
  // A slow mouse drag must survive the long-press delay.
  await main.waitForTimeout(600);
  await expect(main.getByRole('menuitem')).toHaveCount(0);
  const first = await tabs(main).first().boundingBox();
  const last = await tabs(main).last().boundingBox();
  await main.mouse.move(start.x + 21, start.y);
  await expect.poll(async () => (await tabs(main).first().boundingBox()).x).toBeCloseTo(first.x + 21, 0);
  await shot(main, output, 'dragging');
  await main.mouse.move(last.x + last.width - 2, start.y, { steps: 6 });
  await expect(main.getByLabel('松开以插入标签')).toBeVisible();
  await expect(main.locator('[data-tab-displaced]')).toHaveCount(1);
  await shot(main, output, 'insertion');
  await main.mouse.up();
  await expect(tabs(main).last()).toHaveAttribute('aria-label', a);
  await expect(canvas(main)).toBeVisible();
  console.log('Native strip reorder committed.');
}

async function inspectPreview(child, output, background) {
  const still = child.locator('canvas[data-preview=true]');
  await expect(canvas(child)).toHaveCount(0);
  if (background) {
    await expect(child.getByRole('status')).toContainText('正在移动');
    await expect(still).toHaveCount(0);
  } else {
    await expect(still).toBeVisible();
    expect(await still.evaluate(node => Math.max(node.width, node.height))).toBeLessThanOrEqual(640);
    const variation = await still.evaluate(node => {
      const pixels = node.getContext('2d').getImageData(0, 0, node.width, node.height).data;
      const values = new Set();
      for (let i = 0; i < pixels.length; i += 256) values.add(pixels[i]);
      return values.size;
    });
    expect(variation).toBeGreaterThan(3);
  }
  await shot(child, output, background ? 'floating-background' : 'floating');
}

async function float(main, output, background = false) {
  const monitors = await main.evaluate(() => window.__TAURI_INTERNALS__.invoke('plugin:window|available_monitors'));
  const primary = monitors.find(item => !item.position.x && !item.position.y) ?? monitors[0];
  const mainOrigin = await geometry(main);
  const strip = await main.getByRole('tablist').boundingBox();
  const stripY = mainOrigin.y + strip.y * mainOrigin.scale;
  // Windows can reposition a test window near the primary work area's top edge.
  // Keep both motion samples away from the main dock regardless of startup placement.
  const y = stripY < 240 * primary.scaleFactor ? 370 : 90;
  const point = { x: Math.round(primary.size.width * .53), y: Math.round(y * primary.scaleFactor) };
  const { grab } = await dragFrom(main, background ? 0 : 1);
  await moveTo(main, point);
  await expect.poll(async () => (await layout(main)).drag?.floating).toBeTruthy();
  const id = (await layout(main)).drag.floating;
  const child = await guest(main, id);
  await expect(child.getByRole('tablist')).toBeVisible();
  await expectAnchored(child, point, grab);
  const before = await geometry(child);
  await moveTo(main, { x: point.x + 66, y: point.y + 68 });
  await expect.poll(async () => (await geometry(child)).x - before.x, { timeout: 4000 }).toBeGreaterThan(40);
  await expectAnchored(child, { x: point.x + 66, y: point.y + 68 }, grab);
  expect((await layout(main)).drag.hit).toBeNull();
  await inspectPreview(child, output, background);
  expect((await layout(main)).windows[0].tabs).toHaveLength(2);
  const other = monitors.find(item => item !== primary);
  if (other) {
    const { position, size } = other.workArea;
    const to = { x: position.x + Math.round(size.width * .25), y: position.y + Math.round(other.scaleFactor * 85) };
    await moveTo(main, to);
    await expect.poll(async () => (await geometry(child)).scale).toBe(other.scaleFactor);
    await expectAnchored(child, to, grab);
    console.log('Crossed monitors, scale factors:', primary.scaleFactor, other.scaleFactor);
  }
  return child;
}

async function detach(main, output) {
  const input = main.locator('textarea[data-computer]');
  await input.focus();
  await expect(input).toBeFocused();
  const cancelled = await float(main, output);
  await main.keyboard.press('Escape');
  await main.mouse.up();
  await expect.poll(() => cancelled.isClosed()).toBe(true);
  await expect(tabs(main)).toHaveCount(2);
  await expect(canvas(main)).toBeVisible();
  await expect(input).toBeFocused();
  await calculatorInput(main, output, 'cancel-keyboard');
  const failed = await float(main, output);
  await failed.evaluate(() => Object.defineProperty(window, 'VideoDecoder', { value: undefined }));
  await main.mouse.up();
  await expect.poll(() => failed.isClosed()).toBe(true);
  const warning = main.getByRole('alert').filter({ hasText: '已保留在原窗口' });
  await expect(warning).toBeVisible();
  await expect(canvas(main)).toBeVisible();
  await expect(tabs(main).last()).toHaveAttribute('aria-selected', 'true');
  await shot(main, output, 'decoder-recovery');
  await warning.getByRole('button', { name: '取消' }).click();
  console.log('Missing WebCodecs at target rolled back and recovered the source frame.');
  const child = await float(main, output);
  await main.mouse.up();
  await expect(tabs(child)).toHaveCount(1);
  await expect(canvas(child)).toBeVisible();
  await expect(child.locator('canvas[data-preview=true]')).toHaveCount(0);
  await expect(tabs(main)).toHaveCount(1);
  await expect(canvas(main)).toBeVisible();
  await button(child, '窗口置顶').click();
  await expect(button(child, '取消置顶')).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => invokeWindow(child, 'is_always_on_top')).toBe(true);
  await shot(child, output, 'detached');
  await button(child, '取消置顶').click();
  await expect(button(child, '窗口置顶')).toBeVisible();
  await expect.poll(() => invokeWindow(child, 'is_always_on_top')).toBe(false);
  expect(await invokeWindow(child, 'is_visible')).toBe(true);
  await shot(main, output, 'after-detach');
  console.log('Escape rolled back, then detached and pinned a live tab in WebView2.');
  return child;
}

async function abandonedDrag(main, output) {
  const original = await layout(main);
  const outside = await float(main, output, true);
  await moveTo(main, { x: -50000, y: -50000 });
  await main.mouse.up();
  await expect.poll(() => outside.isClosed()).toBe(true);
  await expect.poll(() => layout(main)).toEqual(original);
  await expect(canvas(main)).toBeVisible();
  const warning = main.getByRole('alert').filter({ hasText: '已保留在原窗口' });
  await expect(warning).toBeVisible();
  await warning.getByRole('button', { name: '取消' }).click();
  const lost = await float(main, output);
  await invokeWindow(lost, 'close');
  await expect.poll(() => lost.isClosed()).toBe(true);
  await main.mouse.up();
  await expect.poll(() => layout(main)).toEqual(original);
  await expect(canvas(main)).toBeVisible();
  console.log('An invalid desktop drop and closing the provisional window both cancelled the drag.');
}

async function windowModes(main, child, output, id) {
  const size = () => child.evaluate(() => [innerWidth, innerHeight]);
  const original = await size();
  const snapshot = await layout(main);
  await preview(main, child);
  await invokeWindow(child, 'minimize');
  await expect.poll(() => invokeWindow(child, 'is_minimized')).toBe(true);
  await main.mouse.up();
  await expect.poll(() => layout(main)).toEqual(snapshot);
  const warning = main.getByRole('alert').filter({ hasText: '已保留在原窗口' });
  await expect(warning).toBeVisible();
  await warning.getByRole('button', { name: '取消' }).click();
  console.log('Minimizing the target before release cancelled the drop without opening a new window.');
  const search = main.getByRole('textbox', { name: '搜索应用' });
  const app = process.env.REMOTEAI_ANDROID_FIRST;
  await search.fill(app);
  await main.locator('[data-package="' + app + '"]').getByRole('button').first().click();
  await expect.poll(() => invokeWindow(child, 'is_minimized')).toBe(false);
  await expect(canvas(child)).toBeVisible();
  await search.clear();
  expect(await layout(main)).toEqual(snapshot);
  for (const value of [true, false]) {
    await invokeWindow(child, 'toggle_maximize');
    await expect.poll(() => invokeWindow(child, 'is_maximized')).toBe(value);
    await expect(canvas(child)).toBeVisible();
    if (value) await expectSavedMode(id, true);
  }
  await expect.poll(size).toEqual(original);
  await button(child, '全屏').click();
  await expect.poll(() => invokeWindow(child, 'is_fullscreen')).toBe(true);
  // Restoring and immediately entering fullscreen must not leave a stale maximized flag.
  await expectSavedMode(id, false);
  await expect(button(child, '退出全屏')).toBeVisible();
  expect(await invokeWindow(main, 'is_fullscreen')).toBe(false);
  await expect(tabs(child)).toHaveCount(0);
  await expect(canvas(child)).toBeVisible();
  await shot(child, output, 'fullscreen');
  await child.reload({ waitUntil: 'domcontentloaded' });
  await expect(button(child, '退出全屏')).toBeVisible();
  await expect(canvas(child)).toBeVisible();
  await child.keyboard.press('Escape');
  await expect.poll(() => invokeWindow(child, 'is_fullscreen')).toBe(false);
  await expect(tabs(child)).toHaveCount(1);
  await expect.poll(size).toEqual(original);
  expect(await layout(main)).toEqual(snapshot);
  console.log('Native maximize, fullscreen, guest reload and Escape restored the original position and tabs.');
}

async function merge(main, child, output) {
  await reuseWindow(main, child);
  await shot(main, output, 'merge-preview');
  await child.mouse.up();
  await expect.poll(() => child.isClosed()).toBe(true);
  await expect(tabs(main)).toHaveCount(2);
  await expect(tabs(main).first()).toHaveAttribute('aria-selected', 'true');
  await expect(canvas(main)).toBeVisible();
  await shot(main, output, 'merged');
  console.log('Native cross-window drop inserted at slot zero.');
}

async function menuReturn(main, output) {
  const before = await layout(main);
  const original = await tabs(main).allTextContents();
  const child = await byMenu(main, 0);
  await expect(tabs(main)).toHaveCount(1);
  await expect(canvas(main)).toBeVisible();
  await tabs(child).first().click({ button: 'right' });
  const back = child.getByRole('menuitem', { name: '移回主页面' });
  await back.hover();
  await shot(child, output, 'return-menu');
  await back.click();
  await expect.poll(() => child.isClosed()).toBe(true);
  await expect(tabs(main)).toHaveText([...original].reverse());
  await expect(tabs(main).last()).toHaveAttribute('aria-selected', 'true');
  await expect(canvas(main)).toBeVisible();
  await shot(main, output, 'returned');
  await tabs(main).last().click({ button: 'right' });
  await main.getByRole('menuitem', { name: '向左移动标签' }).click();
  await expect(tabs(main)).toHaveText(original);
  await expect.poll(() => layout(main)).toEqual(before);
  await expect(canvas(main)).toBeVisible();
  console.log('The tab menu moved a live tab back to the dashboard and restored its original order.');
}

async function rapidMoves(main, measurements) {
  const before = await layout(main);
  const initialPages = main.context().pages();
  const rounds = measurements?.rounds ?? 3;
  await measurements?.sample(0);
  for (let round = 1; round <= rounds; round++) {
    const child = await byMenu(main, 0);
    // The remaining tab must also resume before another drop can conceal a failed attach.
    await expect(tabs(main)).toHaveCount(1);
    await expect(canvas(main)).toBeVisible();
    await measurements?.checkVideo(main);
    await measurements?.checkVideo(child);
    await preview(child, main);
    await child.mouse.up();
    await expect.poll(() => child.isClosed()).toBe(true);
    await expect(tabs(main)).toHaveCount(2);
    await expect(canvas(main)).toBeVisible();
    expect(await layout(main)).toEqual(before);
    expect(main.context().pages()).toEqual(initialPages);
    await measurements?.sample(round);
  }
  console.log(rounds, 'consecutive tear-off and merge cycles preserved the dashboard and parked browser tab.');
}

async function confirmClose(child) {
  await invokeWindow(child, 'close');
  const dialog = child.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await dialog.locator('.ant-modal-content').evaluate(async node => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const pending = node.closest('.ant-modal-root')?.getAnimations({ subtree: true }) ?? [];
    const entering = pending.filter(a => a.effect?.getComputedTiming().iterations !== Infinity);
    await Promise.allSettled(entering.map(animation => animation.finished));
  });
  return dialog;
}

async function closeWindow(main, child, output) {
  const dialog = await confirmClose(child);
  await shot(child, output, 'close-dialog');
  await dialog.getByRole('button', { name: '移回主页面' }).click();
  await expect.poll(() => child.isClosed()).toBe(true);
  await expect(tabs(main)).toHaveCount(2);
  await expect(canvas(main)).toBeVisible();
  await tabs(main).first().click();
  await expect(canvas(main)).toBeVisible();
}

async function calculatorInput(page, output, capture = 'keyboard') {
  if (process.env.REMOTEAI_ANDROID_FIRST !== 'com.google.android.calculator') return;
  const ink = () => canvas(page).evaluate(node => {
    const ctx = node.getContext('2d');
    const data = ctx.getImageData(node.width / 2, node.height * .09, node.width / 2, node.height * .3).data;
    let pixels = 0;
    for (let i = 0; i < data.length; i += 4) if (data[i] < 90) pixels++;
    return pixels;
  });
  await expect(page.locator('textarea[data-computer]')).toBeFocused();
  const before = await ink();
  await page.keyboard.press('4');
  await expect.poll(ink).toBeGreaterThan(before + 120);
  await shot(page, output, capture);
  await page.keyboard.press('Backspace');
  await expect.poll(async () => Math.abs(await ink() - before)).toBeLessThan(120);
}

async function group(main, output, size, id) {
  const clock = await restoreMaximized(() => byMenu(main, 1), id, invokeWindow);
  const restored = await clock.evaluate(() => [innerWidth, innerHeight]);
  expect(Math.abs(size[0] - restored[0])).toBeLessThan(3);
  expect(Math.abs(size[1] - restored[1])).toBeLessThan(85); // Limited by the monitor's work area.
  const calc = await byMenu(main, 0);
  await expect(tabs(main)).toHaveCount(0);
  await expect(main.getByText('拖动标签到这里合并')).toBeVisible();
  await shot(main, output, 'empty-dock');
  await calculatorInput(calc, output);
  await preview(calc, clock);
  await shot(clock, output, 'window-preview');
  await calc.mouse.up();
  await expect.poll(() => calc.isClosed()).toBe(true);
  await expect(tabs(clock)).toHaveCount(2);
  await expect(tabs(clock).first()).toHaveAttribute('aria-selected', 'true');
  await expect(canvas(clock)).toBeVisible();
  await shot(clock, output, 'group');
  await preview(clock, main);
  await shot(main, output, 'empty-preview');
  await clock.mouse.up();
  await expect(tabs(main)).toHaveCount(1);
  await expect(tabs(clock)).toHaveCount(1);
  await expect(canvas(main)).toBeVisible();
  await expect(canvas(clock)).toBeVisible();
  console.log('Moved between two detached windows and docked in the empty main strip.');
  return clock;
}

async function leaveAndReturn(main, child, output, measurements) {
  const cancel = await confirmClose(child);
  // The five-second acknowledgement timeout applies only when no dialog is displayed.
  await child.waitForTimeout(5_300);
  await expect(cancel).toBeVisible();
  await cancel.getByRole('button', { name: /取\s*消/ }).click();
  await expect(cancel).toHaveCount(0);
  await button(main, '返回发现').click();
  await expect(tabs(main)).toHaveCount(0);
  await measurements?.idle();
  await invokeWindow(main, 'minimize');
  await expect.poll(() => invokeWindow(main, 'is_minimized')).toBe(true);
  await expect(canvas(child)).toBeVisible();
  await button(child, '打开主页面').click();
  await expect.poll(() => invokeWindow(main, 'is_minimized')).toBe(false);
  await expect(tabs(main)).toHaveCount(1);
  await expect(canvas(main)).toBeVisible();
  // Recreate the coordinator while leaving the native tab and both displays alive.
  await canvas(child).evaluate(node => node.setAttribute('data-old-player', 'yes'));
  await main.reload({ waitUntil: 'domcontentloaded' });
  await main.locator('.app-sidebar').getByRole('button', { name: '发现', exact: true }).click();
  await button(main, '连接手机').click();
  await expect(tabs(main)).toHaveCount(1);
  await expect(canvas(main)).toBeVisible();
  await expect(child.locator('[data-old-player]')).toHaveCount(0);
  await expect(canvas(child)).toBeVisible();
  await closeWindow(main, child, output);
  console.log('Cancelled native close, returned to minimized dashboard and confirmed rejoin.');
}

async function unavailableDashboard(main) {
  const expected = await layout(main);
  const child = await byMenu(main, 1);
  await main.goto(new URL('/display-test.html', main.url()).href, { waitUntil: 'load' });
  await invokeWindow(child, 'close');
  await expect.poll(() => child.isClosed()).toBe(true);
  await expect.poll(() => layout(main)).toEqual(expected);
  await main.goto(new URL('/', main.url()).href, { waitUntil: 'domcontentloaded' });
  await main.locator('.app-sidebar').getByRole('button', { name: '发现', exact: true }).click();
  await button(main, '连接手机').click();
  await expect(tabs(main)).toHaveCount(2);
  await expect(canvas(main)).toBeVisible();
  console.log('Closing a window without a reachable dashboard returned its live tab to main.');
}

export async function checkEndAll(main, output) {
  const clock = await byMenu(main, 1);
  await tabs(main).first().click({ button: 'right' });
  await main.getByText('移动到其他窗口', { exact: true }).hover();
  await main.getByRole('menuitem', { name: /窗口 1 ·/ }).last().click();
  await expect(tabs(clock)).toHaveCount(2);
  await expect(tabs(main)).toHaveCount(0);
  const dialog = await confirmClose(clock);
  await shot(clock, output, 'close-group');
  await dialog.getByRole('button', { name: '结束所有会话' }).click();
  await expect.poll(() => clock.isClosed()).toBe(true);
  await expect.poll(async () => (await layout(main)).windows).toHaveLength(1);
  await expect(tabs(main)).toHaveCount(0);
}

export async function checkSecondDevice(main, output, target, state) {
  const device = button(main, '选择 Android 设备');
  const previous = await device.getAttribute('title');
  await device.click();
  await main.getByRole('menuitem').filter({ hasText: target.serial }).click();
  await expect(device).toHaveAttribute('title', target.serial);
  const search = main.getByRole('textbox', { name: '搜索应用' });
  await search.fill(target.app);
  const app = main.locator('[data-package="' + target.app + '"]');
  await app.getByRole('button').first().click();
  await search.clear();
  await expect(tabs(main)).toHaveCount(3);
  await expect(canvas(main)).toBeVisible();
  const running = (await state(main)).sessions;
  const clocks = running.filter(tab => tab.app.package === target.app);
  expect(new Set(clocks.map(tab => tab.serial))).toEqual(new Set([previous, target.serial]));
  expect(new Set(clocks.map(tab => tab.id)).size).toBe(2);
  const child = await byMenu(main, 2);
  await expect(tabs(child)).toHaveAttribute('title', new RegExp(target.serial + '$'));
  await tabs(main).last().click();
  await expect(device).toHaveAttribute('title', previous);
  await expect(canvas(main)).toBeVisible();
  // The launcher's animated icon can be the first valid frame on a cold emulator.
  await child.waitForTimeout(2_500);
  await shot(child, output, 'second-device');
  await preview(child, main);
  await child.mouse.up();
  await expect.poll(() => child.isClosed()).toBe(true);
  await expect(device).toHaveAttribute('title', target.serial);
  await expect(tabs(main).first()).toHaveAttribute('aria-selected', 'true');
  await expect(canvas(main)).toBeVisible();
  expect((await state(main)).sessions).toEqual(running);
  await shot(main, output, 'both-devices');
  await tabs(main).first().locator('..').getByRole('button').click();
  await expect(tabs(main)).toHaveCount(2);
  await expect(device).toHaveAttribute('title', previous);
  await expect(canvas(main)).toBeVisible();
  console.log('Three sessions across two devices. Same package moved and closed independently.');
}

export async function checkWindows(main, output, id, measurements) {
  const before = await layout(main);
  try {
    expect(before.windows).toHaveLength(1);
    await reorder(main, output);
    await abandonedDrag(main, output);
    const child = await detach(main, output);
    const size = await verifyPlacement(child, id, invokeWindow);
    await windowModes(main, child, output, id);
    await merge(main, child, output);
    await menuReturn(main, output);
    await rapidMoves(main, measurements);
    const grouped = await group(main, output, size, id);
    await leaveAndReturn(main, grouped, output, measurements);
    await unavailableDashboard(main);
    expect(await layout(main)).toEqual(before);
  } catch (error) {
    console.log('Native workspace after failure', JSON.stringify(await layout(main)));
    for (const [i, page] of main.context().pages().entries()) {
      if (page.url() === 'about:blank') continue;
      console.log(i, page.url(), (await page.locator('body').innerText()).slice(-260));
      await shot(page, output, 'native-error-' + i).catch(() => {});
    }
    throw error;
  }
}
