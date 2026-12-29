import { expect, test, type Page } from '@playwright/test';
import type { Session, Size } from '../../../shared/android-display/protocol';
import { capture, first, frame, openPanel, selectors } from './android-display-checks';
import { dashboard, deviceBridge, layouts, relay, type Bridge, type Mode } from './android-display-host';

test.skip(!process.env.REMOTEAI_ANDROID_SERIAL || first !== 'com.google.android.calculator',
  'Select an Android test device and Google Calculator.');

type Edge = 'right' | 'bottom' | 'corner';
type Shot = ReturnType<typeof capture>;
const grip = (page: Page, edge: Edge) => page.locator('[data-resize="' + edge + '"]');
const output = (page: Page) => page.locator('output[aria-label="分辨率"]');
const requests = (bridge: Bridge) => bridge.calls.filter(call => call.action === 'resize');

async function decoded(page: Page, size: Size) {
  const { canvas } = selectors(page);
  await expect.poll(() => canvas.evaluate((el: HTMLCanvasElement) => ({ width: el.width, height: el.height })),
    { timeout: 15_000 }).toEqual(size);
  await frame(page);
  await expect(grip(page, 'right')).toHaveAttribute('aria-disabled', 'false');
}

async function openCalculator(page: Page, bridge: Bridge) {
  const { search, row, button } = selectors(page);
  await search.fill(first);
  await expect(search).toBeFocused();
  await expect(search).not.toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
  const launch = row(first).getByRole('button').first();
  await expect(launch).toBeVisible({ timeout: 25_000 });
  await expect(button('选择 Android 设备')).toHaveAttribute('title', process.env.REMOTEAI_ANDROID_SERIAL!);
  await launch.click();
  await search.clear();
  await button('运行中').click();
  await frame(page);
  await decoded(page, { width: 720, height: 1280 });
  const [session] = (await bridge.state()).sessions;
  expect(session.app.package).toBe(first);
  // The launch icon is also a valid frame. Wait for the calculator keypad in the lower half.
  await expect.poll(() => selectors(page).canvas.evaluate((node: HTMLCanvasElement) => {
    const { data } = node.getContext('2d')!.getImageData(0, node.height * .7, node.width, node.height * .25);
    return data.some((value, i) => i % 4 === 0 && value < 100);
  })).toBe(true);
  return session;
}

async function checkEdges(page: Page) {
  const { canvas } = selectors(page);
  const box = (await canvas.boundingBox())!;
  for (const edge of ['right', 'bottom', 'corner'] as const) {
    const handle = grip(page, edge);
    await expect(handle).toBeInViewport({ ratio: .999 });
    await expect(handle).toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
    const bounds = (await handle.boundingBox())!;
    expect(bounds.x).toBeCloseTo(box.x + (edge === 'bottom' ? 0 : box.width));
    expect(bounds.y).toBeCloseTo(box.y + (edge === 'right' ? 0 : box.height));
    if (edge === 'right') expect(bounds.height).toBeCloseTo(box.height);
    if (edge === 'bottom') expect(bounds.width).toBeCloseTo(box.width);
    expect(Math.min(bounds.width, bounds.height)).toBeGreaterThanOrEqual(16);
    const cursor = { right: 'ew-resize', bottom: 'ns-resize', corner: 'nwse-resize' };
    await expect(handle).toHaveCSS('cursor', cursor[edge]);
  }
}

async function dragPoints(page: Page, edge: Edge, dx: number, dy: number) {
  const handle = grip(page, edge);
  await handle.scrollIntoViewIfNeeded();
  const box = (await handle.boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  const scale = await selectors(page).canvas.evaluate((el: HTMLCanvasElement) => ({
    x: el.clientWidth / el.width, y: el.clientHeight / el.height,
  }));
  return { x, y, toX: x + scale.x * dx, toY: y + scale.y * dy };
}

async function move(page: Page, edge: Edge, dx: number, dy: number) {
  const points = await dragPoints(page, edge, dx, dy);
  await page.mouse.move(points.x, points.y);
  await page.mouse.down();
  await page.mouse.move(points.toX, points.toY, { steps: 7 });
}

async function drag(page: Page, bridge: Bridge, shot: Shot, change: {
  edge: Edge; dx: number; dy: number; next: Size;
}) {
  const { edge, dx, dy, next } = change;
  const before = requests(bridge).length;
  await move(page, edge, dx, dy);
  await expect(output(page)).toHaveText(next.width + ' × ' + next.height);
  await checkEdges(page);
  await shot(edge);
  expect(requests(bridge)).toHaveLength(before);
  await page.mouse.up();
  await expect(output(page)).toHaveCount(0);
  await decoded(page, next);
  expect(requests(bridge).slice(before)).toEqual([expect.objectContaining({ ...next, fit: false })]);
  await checkEdges(page);
}

async function cancelled(page: Page, bridge: Bridge, initial: Session) {
  const before = requests(bridge).length;
  await grip(page, 'right').click();
  await grip(page, 'corner').click({ button: 'right' });
  await move(page, 'corner', -80, -80);
  await expect(output(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(output(page)).toHaveCount(0);
  await page.mouse.up();
  await move(page, 'bottom', 0, -80);
  await expect(output(page)).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await expect(output(page)).toHaveCount(0);
  await page.mouse.up();
  expect((await bridge.state()).sessions).toEqual([initial]);
  expect(requests(bridge)).toHaveLength(before);
}

async function resizeAll(page: Page, bridge: Bridge, shot: Shot, initial: Session) {
  await checkEdges(page);
  await page.mouse.move(0, 0);
  await shot('ready');
  const checkpoint = bridge.calls.length;
  await cancelled(page, bridge, initial);
  await drag(page, bridge, shot, { edge: 'right', dx: 144, dy: -56, next: { width: 864, height: 1280 } });
  await drag(page, bridge, shot, { edge: 'bottom', dx: 72, dy: -192, next: { width: 864, height: 1088 } });
  const final = { width: 768, height: 960 };
  await drag(page, bridge, shot, { edge: 'corner', dx: -96, dy: -128, next: final });
  expect((await bridge.state()).sessions).toEqual([{ ...initial, config: { ...initial.config, ...final } }]);
  expect(bridge.calls.slice(checkpoint).filter(call =>
    ['input', 'open', 'restart', 'attach', 'detach'].includes(call.action))).toEqual([]);
  await page.mouse.move(0, 0);
  await shot('applied');
}

async function touchResize(page: Page, bridge: Bridge, shot: Shot) {
  const touch = await page.context().newCDPSession(page);
  const checkpoint = bridge.calls.length;
  try {
    const { x, y, toX, toY } = await dragPoints(page, 'corner', -80, -64);
    const begin = async () => {
      await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
      await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: toX, y: toY }] });
      await expect(output(page)).toHaveText('688 × 896');
    };
    await begin();
    await touch.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
    await expect(output(page)).toHaveCount(0);
    await begin();
    await shot('touch');
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await decoded(page, { width: 688, height: 896 });
  } finally { await touch.detach(); }
  expect(bridge.calls.slice(checkpoint).filter(call => ['input', 'resize'].includes(call.action)))
    .toEqual([expect.objectContaining({ action: 'resize', width: 688, height: 896, fit: false })]);
}

async function keyboardAndZoom(page: Page, shot: Shot) {
  const { button, panel } = selectors(page);
  const width = panel.getByRole('separator', { name: '宽度', exact: true });
  const height = panel.getByRole('separator', { name: '高度', exact: true });
  await width.press('ArrowRight');
  await decoded(page, { width: 776, height: 960 });
  await height.press('ArrowUp');
  await decoded(page, { width: 776, height: 952 });
  await expect(height).toHaveAttribute('aria-valuenow', '952');
  await button('切换横屏').click();
  await decoded(page, { width: 952, height: 776 });
  await button('画面缩放').click();
  await page.getByRole('menuitem', { name: /原始尺寸/ }).click();
  await move(page, 'corner', -144, -80);
  await expect(output(page)).toHaveText('808 × 696');
  await shot('zoom');
  await page.mouse.up();
  await decoded(page, { width: 808, height: 696 });
  await expect(grip(page, 'corner')).toBeInViewport({ ratio: .999 });
}

async function cancelFullscreenDrag(page: Page, bridge: Bridge, shot: Shot) {
  const { button, panel } = selectors(page);
  const before = requests(bridge).length;
  await button('全屏').click();
  await expect(button('退出全屏')).toBeVisible();
  await expect.poll(async () => (await panel.locator('[data-full=true]').boundingBox())?.width)
    .toBe(page.viewportSize()!.width);
  await checkEdges(page);
  await move(page, 'bottom', 0, -80);
  await expect(output(page)).toHaveText('768 × 880');
  await shot('fullscreen');
  await page.keyboard.press('Escape');
  await expect(output(page)).toHaveCount(0);
  await page.mouse.up();
  expect(requests(bridge)).toHaveLength(before);
  await button('退出全屏').click();
  await expect(button('全屏')).toBeVisible();
}

async function manualFromAuto(page: Page, bridge: Bridge, shot: Shot) {
  const { button } = selectors(page);
  await button('更多操作').click();
  await page.getByRole('menuitem', { name: '显示设置' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByText('随窗口调整', { exact: true }).click();
  await dialog.locator('.ant-btn-primary').click();
  await expect.poll(() => requests(bridge).some(call => call.fit && call.width !== 768)).toBe(true);
  const { width, height, fit } = (await bridge.state()).sessions[0].config;
  expect(fit).toBe(true);
  await decoded(page, { width, height });
  const before = requests(bridge).length;
  await move(page, 'right', 80, 0);
  await page.setViewportSize({ width: 1240, height: 740 });
  // Hold past the automatic fit debounce, then release to opt out for this session.
  await page.waitForTimeout(400);
  await expect(output(page)).toHaveText((width + 80) + ' × ' + height);
  await shot('adaptive');
  await page.mouse.up();
  await decoded(page, { width: width + 80, height });
  await page.setViewportSize({ width: 1360, height: 850 });
  await page.waitForTimeout(400);
  expect(requests(bridge).slice(before)).toEqual([expect.objectContaining({ width: width + 80, height, fit: false })]);
}

async function detached(page: Page, bridge: Bridge, name: string) {
  const { tabs } = selectors(page);
  await tabs.first().click({ button: 'right' });
  const popup = page.waitForEvent('popup');
  await page.getByRole('menuitem', { name: '移动到新窗口' }).click();
  const guest = await popup;
  await guest.setViewportSize({ width: 390, height: 560 });
  const shot = capture(guest, 'resize-' + name);
  await frame(guest);
  await expect(tabs).toHaveCount(0, { timeout: 18_000 });
  await checkEdges(guest);
  await move(guest, 'right', 96, 0);
  await expect(output(guest)).toHaveText('864 × 960');
  await shot('detached');
  await guest.mouse.up();
  await decoded(guest, { width: 864, height: 960 });
  await selectors(guest).tabs.first().click({ button: 'right' });
  await guest.getByRole('menuitem', { name: '移回主页面' }).click();
  await expect.poll(() => guest.isClosed(), { timeout: 18_000 }).toBe(true);
  await frame(page);
  await decoded(page, { width: 864, height: 960 });
  expect((await bridge.state()).sessions).toHaveLength(1);
}

for (const mode of ['local', 'remote', 'web'] as Mode[]) for (const layout of layouts) {
  const name = mode + '-' + layout.suffix;
  test(name + ' drag Android display resolution', async ({ page, context }) => {
    const server = await relay(context);
    const bridge = deviceBridge();
    const shot = capture(page, 'resize-' + name);
    try {
      await dashboard(page, bridge, server.endpoint, { mode, ...layout });
      await openPanel(page, mode);
      const initial = await openCalculator(page, bridge);
      await resizeAll(page, bridge, shot, initial);
      if (layout.suffix === 'light') {
        await cancelFullscreenDrag(page, bridge, shot);
        await manualFromAuto(page, bridge, shot);
      }
      if (layout.suffix === 'dark') await touchResize(page, bridge, shot);
      if (layout.suffix === 'dark-default') await keyboardAndZoom(page, shot);
      if (layout.suffix === 'light-large') await detached(page, bridge, name);
      expect((await bridge.state()).sessions[0].displayId).toBe(initial.displayId);
      await selectors(page).button('关闭' + initial.app.name).click();
      await expect(selectors(page).tabs).toHaveCount(0);
    } catch (error) {
      bridge.report();
      if (!page.isClosed()) await shot('failure');
      throw error;
    } finally {
      await page.close();
      await server.close();
      await bridge.close();
    }
  });
}
