import { expect, type Locator, type Page } from '@playwright/test';
import type { Bridge, Mode } from './android-display-host';

export const first = process.env.REMOTEAI_ANDROID_FIRST!;
export const second = process.env.REMOTEAI_ANDROID_SECOND!;
type Shot = (state: string) => Promise<void>;

export function selectors(page: Page) {
  const entry = page.getByRole('button', { name: 'Android 副屏', exact: true });
  const panel = page.getByRole('region', { name: 'Android 副屏', exact: true });
  const button = (name: string) => panel.getByRole('button', { name, exact: true });
  const search = panel.getByRole('textbox', { name: '搜索应用' });
  const list = panel.getByRole('list', { name: '应用列表' });
  const row = (id: string) => list.locator('[data-package="' + id + '"]');
  const canvas = panel.locator('canvas[data-ready=true]');
  const tabs = panel.getByRole('tab');
  return { entry, panel, button, search, list, row, canvas, tabs };
}

export async function openPanel(page: Page, mode: Mode) {
  const { entry, panel, button } = selectors(page);
  await entry.click();
  await expect(panel).toBeVisible({ timeout: 20_000 });
  if (mode === 'local' || (await button('选择电脑').innerText()).includes('Office PC')) return;
  await button('选择电脑').click();
  await page.getByRole('menuitemradio', { name: 'Office PC 在线' }).click({ timeout: 10_000 });
  await expect(button('选择电脑')).toContainText('Office PC');
}

export async function frame(page: Page) {
  const { canvas } = selectors(page);
  await expect(canvas).toBeVisible({ timeout: 18_000 });
  await expect.poll(() => canvas.evaluate((node: HTMLCanvasElement) => {
    const ctx = node.getContext('2d')!;
    const colors = new Set<number>();
    for (let i = 1; i < 20; i++) for (let j = 1; j < 20; j++) {
      colors.add(ctx.getImageData(node.width * i / 20, node.height * j / 20, 1, 1).data[0]);
    }
    return colors.size;
  }), { timeout: 10_000 }).toBeGreaterThan(3);
}

export async function waitForPopup(content: Locator) {
  await expect(content).toBeVisible();
  // Ant Design mounts the overlay before the dialog/menu finishes entering.
  await content.evaluate(async node => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const entered: Promise<Animation>[] = [];
    for (let current: Element | null = node; current; current = current.parentElement) {
      for (const animation of current.getAnimations()) {
        if (animation.effect?.getComputedTiming().iterations !== Infinity) entered.push(animation.finished);
      }
    }
    await Promise.allSettled(entered);
  });
  await expect.poll(() => content.evaluate(node => {
    for (let el: Element | null = node; el; el = el.parentElement) {
      if (Number(getComputedStyle(el).opacity) < 0.99) return false;
    }
    const box = node.getBoundingClientRect();
    return box.width > 75 && box.height > 16 && box.top >= 0 && box.bottom <= innerHeight;
  })).toBe(true);
}

export function capture(page: Page, prefix: string) {
  return async (state: string) => {
    const path = '../../.artifacts/android-display/screens/' + prefix + '-' + state + '.png';
    if (['info', 'interrupted-info', 'restored-info', 'settings', 'interrupted-settings', 'restart', 'pair', 'paired']
      .includes(state)) {
      await waitForPopup(page.getByRole('dialog').locator('.ant-modal-content'));
    }
    if (['context', 'longpress', 'more'].includes(state)) await waitForPopup(page.getByRole('menu').last());
    if (state === 'volume') await waitForPopup(page.locator('.ant-popover-inner').last());
    await page.screenshot({ path, animations: 'disabled', caret: 'initial' });
  };
}

export async function longPress(page: Page, target: Locator, item = '添加收藏') {
  const box = (await target.boundingBox())!;
  const point = { x: box.x + box.width / 3, y: box.y + box.height / 2 };
  const client = await page.context().newCDPSession(page);
  try {
    await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
    await expect(page.getByRole('menuitem', { name: item })).toBeVisible();
    await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  } finally { await client.detach(); }
}

export async function checkList(page: Page, shot: Shot) {
  const { panel, list, search, row, button } = selectors(page);
  await expect(list.getByRole('listitem').first()).toBeVisible({ timeout: 25_000 });
  await expect(panel).toContainText('选择应用开始使用');
  const metrics = await list.evaluate((el: HTMLElement) => ({
    viewport: el.clientHeight, total: el.scrollHeight,
    width: getComputedStyle(el, '::-webkit-scrollbar').width,
    color: getComputedStyle(el).scrollbarColor, track: el.offsetWidth - el.clientWidth,
    buttons: getComputedStyle(el, '::-webkit-scrollbar-button').display,
    thumb: getComputedStyle(el, '::-webkit-scrollbar-thumb').minHeight,
    edge: el.parentElement!.getBoundingClientRect().right - el.getBoundingClientRect().right,
  }));
  expect(metrics.total).toBeGreaterThan(metrics.viewport);
  expect(metrics).toMatchObject({ width: '8px', color: 'auto', track: 8, buttons: 'none', thumb: '36px' });
  expect(metrics.edge).toBeCloseTo(0);
  await list.hover();
  await shot('empty');
  await page.mouse.wheel(0, metrics.total);
  await expect.poll(() => list.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThan(2);
  await shot('end');
  await search.fill(first);
  await expect(search).toBeFocused();
  const caret = (el: HTMLElement) => getComputedStyle(el).caretColor;
  expect(await search.evaluate(caret)).not.toBe('rgba(0, 0, 0, 0)');
  expect(await button('全部').evaluate(caret)).toBe('rgba(0, 0, 0, 0)');
  await expect(row(first)).toBeVisible();
  await expect.poll(() => list.evaluate(el => el.scrollHeight === el.clientHeight)).toBe(true);
  expect(await list.evaluate((el: HTMLElement) => el.offsetWidth - el.clientWidth)).toBe(0);
  await expect.poll(() => row(first).locator('img').evaluate((img: HTMLImageElement) => img.naturalWidth))
    .toBeGreaterThan(16);
  await shot('search');
  await checkAppMenu(page, shot);
}

async function checkAppMenu(page: Page, shot: Shot) {
  const { row, search, button, list } = selectors(page);
  const item = row(first).getByRole('button').first();
  await item.click({ button: 'right' });
  const actions = page.getByRole('menuitem');
  await expect(actions).toHaveCount(9);
  await expect(page.getByRole('menuitem', { name: '卸载应用' })).toBeVisible();
  const menu = await actions.allTextContents();
  await shot('context');
  await page.getByRole('menuitem', { name: '应用信息' }).click();
  await expect(page.getByRole('dialog')).toContainText(first);
  await shot('info');
  await page.getByRole('dialog').locator('.ant-modal-close').click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await longPress(page, item);
  expect(await actions.allTextContents()).toEqual(menu);
  await shot('longpress');
  await page.getByRole('menuitem', { name: '添加收藏' }).click();
  await search.clear();
  await button('收藏').click();
  await expect(list.getByRole('listitem')).toHaveCount(1);
  await expect(row(first)).toBeVisible();
}

export async function checkDevices(page: Page, shot: Shot) {
  const { button } = selectors(page);
  await button('管理连接').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('USB 已连接');
  await dialog.getByText('配对', { exact: true }).click();
  await expect(dialog.getByRole('button', { name: /配\s*对/ })).toBeDisabled();
  await shot('pair');
  await dialog.locator('.ant-modal-close').click();
  await expect(dialog).toHaveCount(0);
}

// Compare the actual expression drawn by Google Calculator. Ignore its blinking caret and codec noise.
function expressionPixels(canvas: Locator) {
  return canvas.evaluate((node: HTMLCanvasElement) => {
    const { width, height } = node;
    const ctx = node.getContext('2d')!;
    const pixels = width > height
      ? ctx.getImageData(width * .87, height * .15, width * .092, height * .18)
      : ctx.getImageData(width * .70, height * .08, width * .24, height * .12);
    const ink: number[] = [];
    for (let i = 0; i < pixels.data.length; i += 4) {
      if (Math.abs(pixels.data[i + 1] - pixels.data[1]) <= 110) continue;
      // Use the full frame's stride so a shifted crop edge cannot wrap into the next row.
      const pixel = i / 4;
      ink.push(Math.floor(pixel / pixels.width) * width + pixel % pixels.width);
    }
    return { ink, width };
  });
}

export async function expression(canvas: Locator) {
  return (await expressionPixels(canvas)).ink;
}

function overlap(ink: number[], reference: Set<number>, offset = 0) {
  let common = 0;
  for (const pixel of ink) if (reference.has(pixel + offset)) common++;
  return 2 * common / (ink.length + reference.size);
}

export async function expressionMatch(canvas: Locator, reference: Set<number>, drift = 0) {
  const { ink, width } = await expressionPixels(canvas);
  let best = 0;
  for (let y = -drift; y <= drift; y++) {
    for (let x = -drift; x <= drift; x++) best = Math.max(best, overlap(ink, reference, y * width + x));
  }
  return best;
}

/** Wait for the digits to stop animating before keeping a reference for later handoffs. */
export async function portraitReference(canvas: Locator, digits: 1 | 2 = 2) {
  const minimum = digits === 1 ? 350 : 1400;
  let reference = new Set<number>();
  let matches = 0;
  await expect.poll(async () => {
    const ink = await expression(canvas);
    if (ink.length > minimum && overlap(ink, reference) > .97) {
      matches++;
    } else {
      reference = new Set(ink.length > minimum ? ink : []);
      matches = 0;
    }
    return matches;
  }, { intervals: [180], message: 'Wait for a stable portrait calculation' }).toBe(2);
  return reference;
}

async function checkMixedInput(canvas: Locator, bridge: Bridge, sessionId: string) {
  const bounds = (await canvas.boundingBox())!;
  expect(bounds.width / bounds.height).toBeCloseTo(9 / 16, 2);
  const tap = (y: number) => canvas.click({ position: { x: bounds.width * .125, y: bounds.height * y } });
  const clear = async () => {
    await tap(.47);
    await expect.poll(async () => (await expression(canvas)).length).toBeLessThan(350);
  };
  await clear();
  await canvas.press('7');
  await canvas.press('3');
  const reference = await portraitReference(canvas);
  for (let attempt = 0; attempt < 3; attempt++) {
    await clear();
    const start = bridge.calls.length;
    await tap(.59);
    await canvas.press('3');
    await expect.poll(() => expressionMatch(canvas, reference),
      { message: 'Tapping 7 then immediately typing 3 must render 73' }).toBeGreaterThan(.87);
    const inputs = bridge.calls.slice(start).filter(req => req.action === 'input');
    expect(inputs.every(req => req.id === sessionId)).toBe(true);
    expect(inputs.flatMap(req => req.events).map(event => event.kind)).toEqual(['touch', 'touch', 'key', 'key']);
  }
}

export async function checkInput(page: Page, bridge: Bridge, shot: Shot) {
  const { canvas, panel, button } = selectors(page);
  await frame(page);
  await expect(button('主屏幕')).toBeDisabled();
  await expect(button('最近任务')).toBeDisabled();
  const { sessions } = await bridge.state();
  expect(sessions).toHaveLength(1);
  const active = sessions[0];
  await page.waitForTimeout(450);
  await checkMixedInput(canvas, bridge, active.id);
  await page.waitForTimeout(460);
  await shot('portrait');
  expect(await panel.evaluate(el => el.scrollHeight - el.clientHeight)).toBeLessThan(2);
  const split = panel.getByRole('separator', { name: '调整应用栏宽度' });
  const bounds = (await split.boundingBox())!;
  await page.mouse.move(bounds.x + 3, bounds.y + 55);
  await page.mouse.down();
  await page.mouse.move(bounds.x + 46, bounds.y + 55, { steps: 6 });
  await page.mouse.up();
  expect((await split.boundingBox())!.x).toBeGreaterThan(bounds.x + 15);
  await split.dblclick();
  await button('收起应用栏').click();
  await expect(button('展开应用栏')).toBeVisible();
  await shot('collapsed');
  await button('展开应用栏').click();
  return checkVolume(page, shot, active.app.audio);
}

async function checkVolume(page: Page, shot: Shot, supported: boolean) {
  const { button } = selectors(page);
  if (supported && await button('静音').isVisible()) {
    await button('静音').hover();
    const slider = page.getByRole('slider', { name: '播放音量' });
    await expect(slider).toBeVisible();
    await slider.press('ArrowLeft');
    await expect(slider).toHaveAttribute('aria-valuenow', '0.79');
    await shot('volume');
    await button('静音').click();
    await expect(button('取消静音')).toHaveAttribute('aria-disabled', 'false');
    return true;
  }
  await expect(button('取消静音')).toHaveAttribute('aria-disabled', 'true');
  return false;
}

export async function checkToolbar(page: Page, mode: Mode, shot: Shot) {
  const { button, panel, canvas } = selectors(page);
  await button('画面缩放').click();
  await page.getByRole('menuitem', { name: /原始尺寸/ }).click();
  await expect.poll(() => canvas.evaluate((el: HTMLCanvasElement) => el.clientWidth === el.width)).toBe(true);
  await shot('original');
  await button('画面缩放').click();
  await page.getByRole('menuitem', { name: '适应窗口' }).click();
  await button('更多操作').click();
  await shot('more');
  await page.getByRole('menuitem', { name: '显示设置' }).click();
  await expect(page.getByRole('dialog')).toContainText('分辨率');
  await shot('settings');
  await page.getByRole('dialog').locator('.ant-modal-close').click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  if (mode === 'web') {
    const [download] = await Promise.all([page.waitForEvent('download'), button('截图').click()]);
    expect(download.suggestedFilename()).toMatch(/\.png$/);
    expect(await download.failure()).toBeNull();
  } else {
    await button('截图').click();
    await expect.poll(() => page.evaluate(() => window.androidCapture?.startsWith('data:image/png;base64,')))
      .toBe(true);
  }
  await button('更多操作').click();
  await page.getByRole('menuitem', { name: '性能统计' }).click();
  await expect(panel).toContainText('FPS');
  // Exercise the in-WebView fallback on the narrow layouts as well as the native fullscreen API.
  if (page.viewportSize()!.width < 1000) await panel.evaluate(() => {
    Object.defineProperty(Element.prototype, 'requestFullscreen', { value: undefined, configurable: true });
  });
  await button('全屏').click();
  await expect(button('退出全屏')).toBeVisible();
  await page.mouse.move(0, 0);
  await expect.poll(async () => (await canvas.boundingBox())!.width).toBeGreaterThan(900);
  await expect.poll(async () => (await panel.locator('[data-full=true]').boundingBox())!.width)
    .toBe(page.viewportSize()!.width);
  await shot('full');
  await button('退出全屏').click();
  await expect(button('全屏')).toBeVisible();
}

export async function checkReconfigure(page: Page, bridge: Bridge, shot: Shot) {
  const { button, canvas, tabs } = selectors(page);
  const original = (await bridge.state()).sessions;
  const open = async () => {
    await button('更多操作').click();
    await page.getByRole('menuitem', { name: '显示设置' }).click();
    return page.getByRole('dialog');
  };
  const display = await open();
  await display.getByText('随窗口调整', { exact: true }).click();
  await display.locator('.ant-btn-primary').click();
  await expect.poll(() => canvas.evaluate((el: HTMLCanvasElement) => el.width)).not.toBe(1280);
  const dynamic = (await bridge.state()).sessions[0];
  expect(dynamic.id).toBe(original[0].id);
  expect(dynamic.config.fit).toBe(true);
  const start = bridge.calls.length;
  const dimensions = () => canvas.evaluate((el: HTMLCanvasElement) => [el.width, el.height]);
  const wide = await dimensions();
  expect(wide[0]).toBeGreaterThan(wide[1]);
  await button('切换竖屏').click();
  await expect.poll(async () => {
    const [width, height] = await dimensions();
    return width < height;
  }, { timeout: 12_000 }).toBe(true);
  await button('切换横屏').click();
  await expect.poll(dimensions, { timeout: 12_000 }).toEqual(wide);
  expect((await bridge.state()).sessions[0]).toEqual(dynamic);
  expect(bridge.calls.slice(start).filter(request => request.action === 'resize')).toHaveLength(2);
  const settings = await open();
  await expect(settings.getByLabel('宽度', { exact: true })).toHaveValue(String(dynamic.config.width));
  await expect(settings.getByLabel('高度', { exact: true })).toHaveValue(String(dynamic.config.height));
  await settings.getByText('自定义分辨率', { exact: true }).click();
  await settings.getByLabel('宽度', { exact: true }).fill('960');
  await settings.getByLabel('高度', { exact: true }).fill('540');
  await settings.getByLabel('像素密度 (DPI)', { exact: true }).fill('240');
  await settings.getByLabel('帧率上限 (FPS)', { exact: true }).fill('30');
  await settings.getByLabel('码率 (Mbps)', { exact: true }).fill('4');
  await expect(settings).toContainText('未保存');
  await shot('restart');
  await settings.locator('.ant-btn-primary').click();
  await expect.poll(async () => (await bridge.state()).sessions[0].id, { timeout: 14_000 }).not.toBe(original[0].id);
  await frame(page);
  await expect(tabs).toHaveCount(2);
  const updated = (await bridge.state()).sessions;
  expect(updated[0].displayId).not.toBe(original[0].displayId);
  expect(updated[0].config).toMatchObject({ width: 960, height: 540, dpi: 240, bitrate: 4_000_000, fps: 30 });
  expect(updated[1].id).toBe(original[1].id);
}

async function checkInterruptedInfo(page: Page, bridge: Bridge, shot: Shot) {
  const { button, row } = selectors(page);
  const dialog = page.getByRole('dialog');
  await button('更多操作').click();
  await page.getByRole('menuitem', { name: '显示设置' }).click();
  await expect(dialog).toContainText('画面连接已断开');
  await expect(dialog.locator('.ant-btn-primary')).toHaveText('应用并重启');
  await shot('interrupted-settings');
  await dialog.locator('.ant-modal-close').click();
  await expect(dialog).toHaveCount(0);
  await button('全部').click();
  await expect(row(second)).toHaveAttribute('data-active', 'true');
  await row(second).getByRole('button').first().click({ button: 'right' });
  await page.getByRole('menuitem', { name: '应用信息' }).click();
  await expect(dialog).toContainText('画面连接已断开');
  await expect(dialog).not.toContainText('运行中');
  await expect(dialog).not.toContainText('虚拟屏幕');
  await shot('interrupted-info');
  bridge.reportInterruption();
  // A host state update should refresh the open dialog without starting a new Android display.
  await expect(dialog).toContainText('虚拟屏幕 ' + (await bridge.state()).sessions[1].displayId, { timeout: 12_000 });
  await expect(dialog).not.toContainText('画面连接已断开');
  await frame(page);
  await shot('restored-info');
  await dialog.locator('.ant-modal-close').click();
  await expect(dialog).toHaveCount(0);
  await button('运行中').click();
}

async function checkInterruption(page: Page, bridge: Bridge, shot: Shot, id: string) {
  const { button, panel, tabs, row } = selectors(page);
  const count = panel.locator('footer');
  await expect(count).toHaveText('运行中 2');
  bridge.reportInterruption(id);
  // Let the host subscription see the interruption before a manual refresh. Otherwise it can
  // miss the entire simulated outage and suppress the identical recovery snapshot.
  await expect(button('重启会话')).toBeVisible({ timeout: 10_000 });
  await expect(panel.locator('[data-resize]')).toHaveCount(0);
  await button('刷新设备和应用').click();
  await expect(tabs).toHaveCount(2);
  await expect(tabs.last()).toHaveAttribute('aria-selected', 'true');
  await expect(count).toHaveText('运行中 1');
  await expect(button('切换横屏')).toBeDisabled();
  await expect(button('截图')).toBeDisabled();
  await expect(row(first)).toBeVisible();
  await expect(row(second)).toHaveCount(0);
  await expect(button('刷新设备和应用')).toBeEnabled();
  await page.mouse.move(0, 0);
  await shot('interrupted');
  await checkInterruptedInfo(page, bridge, shot);
  await expect(count).toHaveText('运行中 2');
  await expect(panel.locator('[data-resize]')).toHaveCount(3);
  await expect(button('切换横屏')).toBeEnabled();
  await expect(row(second)).toHaveAttribute('data-active', 'true');
  expect((await bridge.state()).sessions[1].id).toBe(id);
}

async function checkPause(page: Page, bridge: Bridge, ids: string[], viaSettings: boolean) {
  const { button, entry, panel, tabs, row } = selectors(page);
  const navigation = page.locator('.app-sidebar, .desktop-sidebar');
  if (viaSettings) await navigation.getByRole('button', { name: '设置', exact: true }).click();
  else await button('返回发现').click();
  await expect(panel).toHaveCount(0);
  const checkpoint = bridge.calls.length;
  await page.waitForTimeout(5200);
  expect(bridge.calls.slice(checkpoint).filter(call => call.action !== 'detach')).toEqual([]);
  if (viaSettings) await navigation.getByRole('button', { name: '发现', exact: true }).click();
  await expect(entry).toBeVisible();
  await entry.click();
  await expect(tabs).toHaveCount(2, { timeout: 20_000 });
  await frame(page);
  await expect(tabs.first()).toHaveAttribute('aria-selected', 'true');
  expect((await bridge.state()).sessions.map(tab => tab.id)).toEqual(ids);
  await expect(row(first)).toHaveAttribute('data-active', 'true');
}

export async function checkReturn(page: Page, bridge: Bridge, shot: Shot) {
  const { button, panel, tabs, row } = selectors(page);
  const initial = (await bridge.state()).sessions;
  const ids = initial.map(tab => tab.id);
  await checkPause(page, bridge, ids, true);
  await checkPause(page, bridge, ids, false);
  await shot('resumed');
  await button('最近').click();
  await expect(panel.getByRole('listitem').first()).toHaveAttribute('data-package', first);
  await button('运行中').click();
  await row(second).getByRole('button').first().click();
  await frame(page);
  await expect(tabs.last()).toHaveAttribute('aria-selected', 'true');
  await checkInterruption(page, bridge, shot, ids[1]);
  expect(bridge.calls.filter(call => call.action === 'open')).toHaveLength(2);
  await button('关闭' + initial[1].app.name).click();
  await expect(tabs).toHaveCount(1);
  await frame(page);
  expect((await bridge.state()).sessions[0].id).toBe(ids[0]);
  await button('关闭' + initial[0].app.name).click();
  await expect(tabs).toHaveCount(0);
  await expect(panel).toContainText('选择应用开始使用');
  expect((await bridge.state()).sessions).toHaveLength(0);
  await expect(panel).toContainText('暂无运行中的应用');
  await shot('closed');
}
