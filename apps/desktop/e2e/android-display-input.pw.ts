import { setTimeout as delay } from 'node:timers/promises';
import { expect, test, type Locator, type Page } from '@playwright/test';
import type { DisplayRequest } from '../../../shared/android-display/protocol';
import { capture, first, frame, openPanel, second, selectors, waitForPopup } from './android-display-checks';
import { dashboard, deviceBridge, layouts, relay, type Bridge, type Mode } from './android-display-host';

// Google Clock's Cities tab has an offline, non-destructive search box. No city is ever selected.
const hardware = process.env.REMOTEAI_ANDROID_SERIAL && first === 'com.google.android.deskclock' && second;
const modes: Mode[] = ['local', 'remote', 'web'];
type Shot = (state: string) => Promise<void>;

// Read the decoded Android image, so changing the browser's canvas scale cannot satisfy the assertions.
async function gestureMarks(canvas: Locator) {
  return canvas.evaluate((node: HTMLCanvasElement) => {
    const { width, height } = node;
    const { data } = node.getContext('2d')!.getImageData(0, 0, width, height);
    let disc = 0, discRows = 0, leftTap = 0, rightTap = 0, contacts = 0;
    for (let i = 0; i < data.length; i += 16) {
      const r = data[i], g = data[i + 1], b = data[i + 2];
      if (b - r > 100 && b - g > 70) {
        disc++;
        discRows += Math.floor(i / 4 / width);
      }
      if (r - g > 70 && g - b > 40) {
        if ((i / 4) % width < width / 2) leftTap++;
        else rightTap++;
      }
      if (g - r > 80 && g - b > 12) contacts++;
    }
    return { disc, discY: discRows / Math.max(1, disc) / height, leftTap, rightTap, contacts };
  });
}

async function verifyWheel(page: Page, canvas: Locator, shot: Shot) {
  const initial = await gestureMarks(canvas);
  const browserScale = await page.evaluate(() => window.devicePixelRatio);
  await canvas.hover();
  await page.mouse.wheel(0, 100);
  await expect.poll(async () => (await gestureMarks(canvas)).discY).toBeLessThan(initial.discY - .05);
  const scrolled = await gestureMarks(canvas);
  expect(scrolled.disc / initial.disc).toBeCloseTo(1, 1);
  expect(scrolled.contacts).toBeLessThan(100);
  await shot('scroll-down');
  await page.keyboard.down('Control');
  try {
    await page.mouse.wheel(0, -100);
    await expect.poll(async () => (await gestureMarks(canvas)).disc).toBeGreaterThan(initial.disc * 1.12);
    await expect.poll(async () => (await gestureMarks(canvas)).contacts).toBeGreaterThan(300);
    await page.waitForTimeout(300);
    expect(await page.evaluate(() => window.devicePixelRatio)).toBe(browserScale);
    await shot('in');
    const zoomed = await gestureMarks(canvas);
    await page.mouse.wheel(0, 100);
    await expect.poll(async () => (await gestureMarks(canvas)).disc).toBeLessThan(zoomed.disc * .9);
    await page.waitForTimeout(300);
    await shot('out');
  } finally {
    await page.keyboard.up('Control');
  }
  await page.mouse.wheel(0, -100);
  await expect.poll(async () => Math.abs((await gestureMarks(canvas)).discY - initial.discY)).toBeLessThan(.02);
  await shot('scroll-up');
}

for (const mode of modes) test(mode + ' Android scroll and Ctrl+wheel pinch gestures', async ({ page, context }) => {
  const emulator = process.env.REMOTEAI_ANDROID_EMULATOR;
  test.skip(!emulator || emulator !== process.env.REMOTEAI_ANDROID_SERIAL || first !== 'ai.remote.display.test.gestures',
    'Requires the isolated Android scale detector fixture');
  const server = await relay(context);
  const bridge = deviceBridge();
  const shot = capture(page, 'gesture-' + mode);
  const { canvas, row, search } = selectors(page);
  // A remote acknowledgement may arrive after most of the wheel frames have been queued.
  const request: Bridge['request'] = async (input, owner) => {
    const reply = await bridge.request(input, owner);
    if (mode === 'remote' && input.action === 'input') await delay(100);
    return reply;
  };
  try {
    await dashboard(page, { request }, server.endpoint, { mode, dark: mode === 'remote', large: mode === 'remote' });
    await openPanel(page, mode);
    await search.fill(first);
    await row(first).getByRole('button').first().click({ timeout: 25_000 });
    await search.clear();
    await frame(page);
    await expect.poll(async () => (await gestureMarks(canvas)).disc).toBeGreaterThan(5000);
    await tap(canvas, .25, .25);
    await expect.poll(async () => (await gestureMarks(canvas)).leftTap).toBeGreaterThan(150);
    await shot('tap');
    // Let the emulator's 15 s display timeout expire. Repeated video packets alone don't prove liveness.
    const screenOff = process.env.REMOTEAI_ANDROID_SCREEN_OFF === '1';
    if (screenOff) await delay(20_000);
    await verifyWheel(page, canvas, shot);
    // A stuck secondary contact would prevent the next tap from reaching the Android view.
    await tap(canvas, .75, .25);
    await expect.poll(async () => (await gestureMarks(canvas)).rightTap).toBeGreaterThan(150);
    if (screenOff) await shot('screen-off');
    const inputs = bridge.calls.filter(request => request.action === 'input');
    expect(new Set(inputs.map(input => input.binding)).size).toBe(1);
    const scrolls = inputs.flatMap(input => input.events).filter(event => event.kind === 'scroll');
    expect(scrolls.map(event => Math.sign(event.dy))).toEqual([-1, 1]);
    await expect(canvas).toBeVisible();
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

async function launch(page: Page) {
  const { search, row } = selectors(page);
  await search.fill(first);
  await expect(row(first).locator('[data-online]')).toHaveCount(0);
  await row(first).getByRole('button').first().click({ timeout: 25_000 });
  await search.clear();
  await frame(page);
  await page.waitForTimeout(1100);
}

async function changeKeyboard(page: Page, bridge: Bridge, shot: Shot, enabled: boolean) {
  const { button, panel } = selectors(page);
  expect(await panel.getByRole('toolbar').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  const previous = (await bridge.state()).sessions[0].id;
  const phone = button('当前使用手机输入法，点击更改');
  const computer = button('当前使用电脑输入法，点击更改');
  await (enabled ? phone : computer).click({ timeout: 8_000 });
  const dialog = page.getByRole('dialog');
  const toggle = dialog.getByRole('switch', { name: '使用电脑输入法' });
  await waitForPopup(dialog.locator('.ant-modal-content'));
  await expect(toggle).toHaveAttribute('aria-checked', String(!enabled));
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-checked', String(enabled));
  await expect(dialog).toContainText('切换输入法需要重启此应用');
  await page.mouse.move(0, 0);
  expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await shot(enabled ? 'enable' : 'disable');
  await dialog.getByRole('button', { name: '应用并重启' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(enabled ? computer : phone).toBeEnabled({ timeout: 18_000 });
  await frame(page);
  const { sessions } = await bridge.state();
  expect(sessions).toHaveLength(1);
  expect(sessions[0].id).not.toBe(previous);
  expect(!!sessions[0].config.computerInput).toBe(enabled);
  await page.waitForTimeout(1200);
}

async function tap(canvas: Locator, x: number, y: number) {
  const bounds = (await canvas.boundingBox())!;
  await canvas.click({ position: { x: bounds.width * x, y: bounds.height * y } });
}

// The fixture marks exact values and any overlapping or repeated SET_TEXT in the decoded image.
async function editorState(canvas: Locator, y: number) {
  return canvas.evaluate((node: HTMLCanvasElement, row) => {
    const ctx = node.getContext('2d')!;
    const [red, green, blue] = ctx.getImageData(node.width * .75, node.height * row, 1, 1).data;
    if (green - red > 40 && green - blue > 20) return 'complete';
    if (red - green > 35 && green - blue > 50) return 'after-home';
    if (red - green > 85 && red - blue > 85) return 'unexpected-write';
    if (red - green > 30 && blue - red > 20) return 'unconfirmed';
    if (green - red > 90 && blue - red > 90) return 'refocused';
    return blue - red > 75 && blue - green > 30 ? 'word' : 'other';
  }, y);
}

function committedText(bridge: Bridge, from: number) {
  return bridge.calls.slice(from).flatMap(call => call.action === 'input'
    ? call.events.flatMap(event => event.kind === 'commit' ? [{ text: event.text, sequence: call.sequence }] : [])
    : []);
}

async function typeReply(page: Page, canvas: Locator, bridge: Bridge) {
  await tap(canvas, .3, .375);
  const from = bridge.calls.length;
  const client = await page.context().newCDPSession(page);
  try {
    await client.send('Input.imeSetComposition', { text: 'beijing', selectionStart: 7, selectionEnd: 7 });
    await client.send('Input.insertText', { text: '北京' });
  } finally { await client.detach(); }
  // Wait only for dispatch. Queue punctuation in a distinct edit while the field still shows the old value.
  await expect.poll(() => committedText(bridge, from), { intervals: [10, 20] }).toHaveLength(1);
  expect(await editorState(canvas, .375)).toBe('other');
  await page.keyboard.insertText('!');
  await expect.poll(() => editorState(canvas, .375), { timeout: 10_000 }).toBe('complete');
  const edits = committedText(bridge, from);
  expect(edits).toEqual([
    { text: '北京', sequence: edits[0].sequence },
    { text: '!', sequence: edits[0].sequence + 1 },
  ]);
}

async function unconfirmedReply(page: Page, bridge: Bridge, shot: Shot) {
  const { canvas, panel } = selectors(page);
  const unknown = panel.getByRole('status').filter({ hasText: '状态未知' });
  const from = bridge.calls.length;
  await page.keyboard.insertText('迟');
  await expect.poll(() => committedText(bridge, from), { intervals: [10, 20] }).toHaveLength(1);
  await page.keyboard.insertText('queued');
  await expect.poll(() => editorState(canvas, .375)).toBe('unconfirmed');
  await expect(unknown).toBeVisible({ timeout: 8000 });
  expect(committedText(bridge, from).map(edit => edit.text)).toEqual(['迟']);
  await shot('unconfirmed');
  // A later key cannot overwrite the old value either. The provider turns red on any second write.
  await page.keyboard.insertText('later');
  await expect.poll(() => committedText(bridge, from).map(edit => edit.text)).toEqual(['迟', 'later']);
  await tap(canvas, .3, .125);
  await page.keyboard.press('Home');
  await page.keyboard.insertText('X');
  await expect.poll(() => editorState(canvas, .125)).toBe('refocused');
  expect(committedText(bridge, from).map(edit => edit.text)).toEqual(['迟', 'later', 'X']);
  await expect(unknown).toHaveCount(0);
  expect(await editorState(canvas, .375)).toBe('unconfirmed');
  await shot('refocused');
}

for (const mode of modes) test(mode + ' Android virtual reply editor', async ({ page, context }) => {
  const emulator = process.env.REMOTEAI_ANDROID_EMULATOR;
  test.skip(!emulator || emulator !== process.env.REMOTEAI_ANDROID_SERIAL || first !== 'ai.remote.display.test.editors',
    'Requires the isolated Android editor fixture');
  const server = await relay(context);
  const bridge = deviceBridge();
  const shot = capture(page, 'editors-' + mode);
  const { canvas, panel } = selectors(page);
  const notice = panel.getByText(/请点击可编辑/);
  try {
    await dashboard(page, bridge, server.endpoint, { mode, dark: mode === 'remote', large: mode === 'remote' });
    await openPanel(page, mode);
    await launch(page);
    await changeKeyboard(page, bridge, shot, true);
    await tap(canvas, .3, .125);
    await page.keyboard.type('ABC');
    await expect.poll(() => editorState(canvas, .125)).toBe('complete');
    await shot('standard');
    await typeReply(page, canvas, bridge);
    await expect(notice).toHaveCount(0);
    expect(await editorState(canvas, .125)).toBe('complete');
    await shot('reply');
    await page.keyboard.press('Home');
    await page.keyboard.insertText('?');
    await expect.poll(() => editorState(canvas, .375)).toBe('after-home');
    await shot('home');
    await unconfirmedReply(page, bridge, shot);
    for (const y of [.625, .875]) {
      await tap(canvas, .3, y);
      await expect(notice).toHaveCount(0);
      await page.keyboard.insertText('blocked');
      await expect(notice).toBeVisible();
      await shot(y === .625 ? 'ambiguous' : 'password');
    }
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

// Inspect the clear control in the real decoded image. It is absent when the query is empty.
async function hasQuery(canvas: Locator) {
  return canvas.evaluate((node: HTMLCanvasElement) => {
    const { width, height } = node;
    const pixels = node.getContext('2d')!.getImageData(.9 * width, .03 * height, .055 * width, .045 * height);
    let ink = 0;
    for (let i = 0; i < pixels.data.length; i += 4) {
      if (Math.abs(pixels.data[i + 1] - pixels.data[1]) > 90) ink++;
    }
    return ink > 24;
  });
}

// The bottom of Clock's empty city search is flat until the phone keyboard appears.
// Look for key labels in the decoded video, regardless of the keyboard's color scheme.
async function hasPhoneKeyboard(canvas: Locator) {
  return canvas.evaluate((node: HTMLCanvasElement) => {
    const { width, height } = node;
    const { data } = node.getContext('2d')!.getImageData(.1 * width, .78 * height, .8 * width, .14 * height);
    let contrast = 0;
    for (let i = 1; i < data.length; i += 4) {
      if (Math.abs(data[i] - data[1]) > 80) contrast++;
    }
    return contrast > 200;
  });
}

async function openSearch(page: Page, phoneKeyboard: boolean) {
  const { canvas } = selectors(page);
  await tap(canvas, .854, .811);
  await page.waitForTimeout(1050);
  await tap(canvas, .36, .05);
  await page.mouse.move(0, 0);
  await page.waitForTimeout(450);
  await expect.poll(() => hasQuery(canvas)).toBe(false);
  await expect.poll(() => hasPhoneKeyboard(canvas), { timeout: 6000 }).toBe(phoneKeyboard);
}

async function checkComposition(page: Page, bridge: Bridge, shot: Shot) {
  const { canvas, panel } = selectors(page);
  const field = panel.locator('textarea[data-computer=true]');
  await expect(field).toBeFocused();
  const start = bridge.calls.length;
  const controls = () => bridge.calls.slice(start).flatMap(req => req.action === 'input' ? req.events : []);
  const client = await page.context().newCDPSession(page);
  try {
    await client.send('Input.imeSetComposition', { text: 'beijing', selectionStart: 7, selectionEnd: 7 });
    await expect(field).toHaveValue('beijing');
    await expect(field).toHaveAttribute('data-composing', 'true');
    await shot('composing');
    expect(controls()).toEqual([]);
    await client.send('Input.insertText', { text: '北京' });
    await expect.poll(() => hasQuery(canvas)).toBe(true);
    await expect(field).toHaveValue('');
    expect(controls()).toEqual([{ kind: 'commit', text: '北京' }]);
    expect(await hasPhoneKeyboard(canvas)).toBe(false);
    await shot('chinese');
    await page.keyboard.press('Backspace');
    await page.waitForTimeout(340);
    expect(await hasQuery(canvas)).toBe(true);
    await page.keyboard.press('Backspace');
    await expect.poll(() => hasQuery(canvas)).toBe(false);
    await page.keyboard.type('ABC');
    await expect.poll(() => hasQuery(canvas)).toBe(true);
    await expect(panel.getByText(/请点击可编辑/)).toHaveCount(0);
    await expect(canvas).toBeVisible();
  } finally { await client.detach(); }
}

async function verify(page: Page, bridge: Bridge, shot: Shot) {
  const { canvas, panel, button } = selectors(page);
  await launch(page);
  await openSearch(page, true);
  await shot('phone');
  await changeKeyboard(page, bridge, shot, true);
  await panel.locator('textarea[data-computer=true]').focus();
  await page.keyboard.insertText('测试');
  await expect(panel.getByText(/请点击可编辑/)).toBeVisible();
  await shot('unavailable');
  await openSearch(page, false);
  await checkComposition(page, bridge, shot);
  await button('关闭' + (await bridge.state()).sessions[0].app.name).click();
  await expect(canvas).toHaveCount(0);
  await expect(panel).toContainText('选择应用开始使用');
  await launch(page);
  expect((await bridge.state()).sessions[0].config.computerInput).toBe(true);
  await changeKeyboard(page, bridge, shot, false);
  await openSearch(page, true);
  await shot('restored');
}

for (const mode of modes) for (const layout of layouts) {
  const prefix = mode + '-' + layout.suffix + '-ime';
  test(prefix + ' committed input in Android Clock', async ({ page, context }) => {
    test.skip(!hardware, 'Select an Android 12+ phone with Google Clock on the Clock tab as the first test app.');
    const server = await relay(context);
    const bridge = deviceBridge();
    const shot: Shot = async state => {
      const path = '../../.artifacts/android-ime/' + prefix + '-' + state + '.png';
      await page.screenshot({ path, animations: 'disabled', caret: 'initial' });
    };
    try {
      await dashboard(page, bridge, server.endpoint, { mode, ...layout });
      await openPanel(page, mode);
      await verify(page, bridge, shot);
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

for (const mode of modes) test(mode + ' legacy Android host keeps the phone keyboard', async ({ page, context }) => {
  const server = await relay(context);
  const app = { package: 'org.example.clock', name: 'Clock', version: '1', icon: '', audio: false };
  const request = async (input: DisplayRequest) => {
    if (input.action === 'state') return {
      devices: [{ name: 'Android', status: 'online', serial: 'test', wifi: false }], sessions: [],
    };
    if (input.action === 'apps') return { apps: [app], total: 1 };
    throw new Error('Unexpected Android command ' + input.action);
  };
  try {
    await dashboard(page, { request }, server.endpoint, { mode, dark: false, large: false });
    await openPanel(page, mode);
    const item = selectors(page).row(app.package);
    await item.getByRole('button').first().click({ button: 'right', timeout: 25_000 });
    await page.getByRole('menuitem', { name: '自定义显示配置' }).click();
    const dialog = page.getByRole('dialog');
    await waitForPopup(dialog.locator('.ant-modal-content'));
    const toggle = dialog.getByRole('switch', { name: '使用电脑输入法' });
    await expect(toggle).toBeDisabled();
    await expect(toggle).toHaveAttribute('aria-checked', 'false');
    await expect(dialog).toContainText('需要 Android 12');
    await page.screenshot({ path: '../../.artifacts/android-ime/' + mode + '-legacy.png',
      animations: 'disabled', caret: 'initial' });
  } finally {
    await page.close();
    await server.close();
  }
});
