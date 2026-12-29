import { expect, test, type Locator, type Page } from '@playwright/test';
import { capture, first, frame, longPress, openPanel, second, selectors, waitForPopup } from './android-display-checks';
import { dashboard, deviceBridge, layouts, relay, type Bridge, type Mode } from './android-display-host';

type Shot = ReturnType<typeof capture>;
const modes: Mode[] = ['local', 'remote', 'web'];
const emulator = process.env.REMOTEAI_ANDROID_EMULATOR;
const fixture = emulator && emulator === process.env.REMOTEAI_ANDROID_SERIAL
  && first === 'ai.remote.display.test.gestures' && second === 'com.android.settings';

// The emulator paints a magenta marker for Back, held Enter and a held finger. The finger turns orange on lift.
async function marker(canvas: Locator, x: number, y: number) {
  return canvas.evaluate((node: HTMLCanvasElement, [u, v]) => {
    const context = node.getContext('2d')!;
    const [red, green, blue] = context.getImageData(node.width * u, node.height * v, 1, 1).data;
    if (red - green > 90 && blue - green > 40) return 'held';
    if (red - green > 80 && green - blue > 35) return 'lifted';
    return 'none';
  }, [x, y]);
}

async function startApp(page: Page, id: string) {
  const { search, row, canvas } = selectors(page);
  await search.fill(id);
  const launch = row(id).getByRole('button').first();
  const name = await launch.getAttribute('aria-label', { timeout: 30_000 });
  await launch.click();
  await search.clear();
  // The previous tab remains visible until the new host display is ready.
  await expect(canvas).toHaveAttribute('aria-label', name!, { timeout: 25_000 });
  await frame(page);
  if (id !== first) return;
  // Android's launch icon is also a valid decoded frame. Wait for the blue disc before sending Back.
  await expect.poll(() => canvas.evaluate((node: HTMLCanvasElement) => {
    const [red, green, blue] = node.getContext('2d')!.getImageData(node.width / 2, node.height * .58, 1, 1).data;
    return blue - red > 100 && blue - green > 70;
  }), { timeout: 18_000 }).toBe(true);
}

async function openEditor(page: Page) {
  const { button, panel } = selectors(page);
  const toolbar = panel.getByRole('toolbar');
  expect(await toolbar.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await button('按键映射').click();
  const dialog = page.getByRole('dialog', { name: '按键映射' });
  await waitForPopup(dialog.locator('.ant-modal-content'));
  const trigger = (index: number) => dialog.getByRole('button', { name: '设置第 ' + index + ' 条映射的按键' });
  const action = (index: number) => page.getByRole('combobox', { name: '设置第 ' + index + ' 条映射的操作' });
  const list = dialog.getByRole('list');
  const add = dialog.getByRole('button', { name: '添加映射' });
  const preview = dialog.getByRole('button', { name: '选择触摸位置' });
  const save = dialog.getByRole('button', { name: /保\s*存/ });
  const cancel = dialog.getByRole('button', { name: /取\s*消/ });
  const reset = dialog.getByRole('button', { name: '恢复默认' });
  return { dialog, trigger, action, list, add, preview, save, cancel, reset };
}

async function defaults(page: Page, bridge: Bridge, shot: Shot) {
  const { canvas } = selectors(page);
  const inputs = () => bridge.calls.flatMap(req => req.action === 'input' ? req.events : []);
  await canvas.click({ button: 'right' });
  await expect.poll(() => marker(canvas, .25, .72)).toBe('none');
  expect(inputs()).toEqual([]);
  await shot('right');
  await page.mouse.down({ button: 'middle' });
  await expect.poll(() => marker(canvas, .25, .72)).toBe('held');
  await page.mouse.up({ button: 'middle' });
  await shot('middle');
  expect(inputs()).toEqual([true, false].map(down => ({ kind: 'key', code: 4, down, meta: 0 })));
}

async function configure(page: Page, shot: Shot) {
  const { trigger, action, dialog, add, preview, save, list } = await openEditor(page);
  await expect(trigger(1)).toHaveText('鼠标中键');
  await shot('defaults');
  await add.click();
  await expect(trigger(2)).toBeFocused();
  await expect(save).toBeDisabled();
  await trigger(2).click({ button: 'middle' });
  await expect(dialog.getByRole('alert')).toContainText('此按键已被使用');
  await page.keyboard.press('q');
  await expect(trigger(2)).toHaveText('Q');
  await dialog.locator('.ant-select-selector').filter({ has: action(2) }).click();
  await waitForPopup(page.locator('.ant-select-dropdown').last());
  const options = page.locator('.ant-select-dropdown .rc-virtual-list-holder');
  expect(await options.evaluate(el => el.offsetWidth - el.clientWidth)).toBe(8);
  await shot('actions');
  await options.hover();
  await page.mouse.wheel(0, 4000);
  await expect.poll(() => options.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThan(2);
  await page.mouse.wheel(0, -4000);
  await expect.poll(() => options.evaluate(el => el.scrollTop)).toBe(0);
  await page.getByRole('option', { name: 'Enter', exact: true }).click();
  const bounds = (await preview.boundingBox())!;
  await preview.click({ position: { x: bounds.width / 4, y: bounds.height / 4 } });
  await expect(trigger(3)).toBeFocused();
  await shot('record');
  await page.keyboard.press('w');
  await expect(trigger(3)).toHaveText('W');
  const point = dialog.getByRole('button', { name: 'W', exact: true });
  const left = () => point.evaluate(el => parseFloat(el.style.left));
  const before = await left();
  await point.click();
  await point.press('ArrowRight');
  expect(await left()).toBeCloseTo(before + 100 / 720, 3);
  await point.press('ArrowLeft');
  expect(await left()).toBeCloseTo(before, 3);
  await expect(save).toBeEnabled();
  expect(await list.evaluate(el => el.scrollHeight <= el.clientHeight && el.offsetWidth === el.clientWidth)).toBe(true);
  await page.mouse.move(0, 0);
  await shot('configured');
  await save.click();
  await expect(dialog).toHaveCount(0);
}

async function exercise(page: Page, shot: Shot) {
  const { canvas } = selectors(page);
  await page.keyboard.down('q');
  await expect.poll(() => marker(canvas, .75, .72)).toBe('held');
  await shot('enter');
  await page.keyboard.up('q');
  await expect.poll(() => marker(canvas, .75, .72)).toBe('none');
  await page.keyboard.down('w');
  await expect.poll(() => marker(canvas, .25, .25)).toBe('held');
  await shot('held');
  await page.keyboard.up('w');
  await expect.poll(() => marker(canvas, .25, .25)).toBe('lifted');
  await shot('released');
}

async function checkList(page: Page, shot: Shot) {
  const { dialog, add, trigger, preview, list, reset, cancel } = await openEditor(page);
  const box = (await preview.boundingBox())!;
  for (const [index, key] of Array.from('asdfghjkl').entries()) {
    await add.click();
    await expect(trigger(index + 4)).toBeFocused();
    await page.keyboard.press(key);
    await preview.click({ position: { x: box.width * (.2 + index % 3 * .3),
      y: box.height * (.43 + Math.floor(index / 3) * .21) } });
  }
  const metrics = await list.evaluate(el => ({
    height: el.scrollHeight, visible: el.clientHeight, track: el.offsetWidth - el.clientWidth,
    edge: el.parentElement!.getBoundingClientRect().right - el.getBoundingClientRect().right,
  }));
  expect(metrics.height).toBeGreaterThan(metrics.visible);
  expect(metrics.track).toBe(8);
  expect(metrics.edge).toBeCloseTo(1);
  await list.hover();
  await page.mouse.wheel(0, -metrics.height);
  await expect.poll(() => list.evaluate(el => el.scrollTop)).toBe(0);
  await page.mouse.wheel(0, metrics.height);
  await expect.poll(() => list.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThan(2);
  await expect(trigger(12)).toHaveText('L');
  await shot('overflow');
  await reset.click();
  await expect(list.getByRole('listitem')).toHaveCount(1);
  await cancel.click();
  await expect(dialog).toHaveCount(0);
}

async function pauseAndResume(page: Page, shot: Shot, bridge: Bridge) {
  const { search, canvas } = selectors(page);
  const initial = bridge.calls.length;
  const events = () => bridge.calls.slice(initial).flatMap(req => req.action === 'input' ? req.events : []);
  await search.focus();
  await page.keyboard.press('w');
  await expect(search).toHaveValue('w');
  expect(await search.evaluate(el => getComputedStyle(el).caretColor)).not.toBe('rgba(0, 0, 0, 0)');
  await shot('typing');
  await search.clear();
  const { dialog, save, trigger } = await openEditor(page);
  expect(await trigger(1).evaluate(el => getComputedStyle(el).caretColor)).toBe('rgba(0, 0, 0, 0)');
  const toggle = dialog.getByRole('switch', { name: '启用自定义映射' });
  await toggle.click();
  await expect(dialog.getByRole('status')).toContainText('自定义映射已暂停');
  await shot('paused');
  await save.click();
  await expect(dialog).toHaveCount(0);
  await page.keyboard.press('w');
  await expect.poll(events).toEqual([true, false].map(down => ({ kind: 'key', code: 51, down, meta: 0 })));
  await canvas.click({ button: 'middle' });
  await expect.poll(() => marker(canvas, .25, .72)).toBe('none');
  await openEditor(page);
  await expect(toggle).toHaveAttribute('aria-checked', 'false');
  await expect(trigger(3)).toHaveText('W');
  await toggle.click();
  await save.click();
  await expect(dialog).toHaveCount(0);
  await page.keyboard.down('w');
  await expect.poll(() => marker(canvas, .25, .25)).toBe('held');
  await search.focus();
  await expect.poll(() => marker(canvas, .25, .25)).toBe('lifted');
  await page.keyboard.up('w');
}

async function detached(page: Page, name: string) {
  const { tabs } = selectors(page);
  await tabs.first().click({ button: 'right' });
  const item = page.getByRole('menuitem', { name: '移动到新窗口' });
  await expect(item).toBeVisible();
  const menu = await page.getByRole('menuitem').allTextContents();
  await page.keyboard.press('Escape');
  await expect(item).toHaveCount(0);
  await longPress(page, tabs.first(), '移动到新窗口');
  expect(await page.getByRole('menuitem').allTextContents()).toEqual(menu);
  const popup = page.waitForEvent('popup');
  await item.click();
  const guest = await popup;
  guest.setDefaultTimeout(15_000);
  const shot = capture(guest, 'keymap-' + name);
  try {
    await guest.setViewportSize({ width: 390, height: 540 });
    await frame(guest);
    await expect(tabs).toHaveCount(0, { timeout: 18_000 });
    const strip = guest.getByRole('tablist');
    expect(await strip.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await shot('narrow-toolbar');
    const { trigger, dialog, save } = await openEditor(guest);
    await expect(trigger(3)).toHaveText('W');
    await expect(save).toBeInViewport({ ratio: 1 });
    expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await shot('narrow');
    await dialog.getByRole('button', { name: '删除第 2 条映射' }).click();
    await expect(trigger(2)).toHaveText('W');
    await save.click();
    await expect(dialog).toHaveCount(0);
    await guest.keyboard.down('w');
    await expect.poll(() => marker(selectors(guest).canvas, .25, .25)).toBe('held');
    await guest.keyboard.up('w');
    await expect.poll(() => marker(selectors(guest).canvas, .25, .25)).toBe('lifted');
    await selectors(guest).tabs.first().click({ button: 'right' });
    const restore = guest.getByRole('menuitem', { name: '移回主页面' });
    await expect(restore).toBeVisible();
    await waitForPopup(guest.getByRole('menu').last());
    await shot('narrow-menu');
    await restore.click();
    await expect.poll(() => guest.isClosed(), { timeout: 18_000 }).toBe(true);
    await frame(page);
    const main = await openEditor(page);
    await expect(main.list.getByRole('listitem')).toHaveCount(2);
    await expect(main.trigger(2)).toHaveText('W');
    await main.cancel.click();
  } catch (error) {
    if (!guest.isClosed()) await shot('narrow-failure');
    throw error;
  }
}

async function languages(page: Page, shot: Shot) {
  const { dialog, cancel } = await openEditor(page);
  const context = page.context();
  await context.setOffline(true);
  try {
    for (const [locale, title] of [
      ['en', 'Key mapping'], ['ja', 'キー割り当て'], ['ru', 'Назначение клавиш'],
      ['unknown', '按键映射'], ['zh', '按键映射'],
    ]) {
      await page.evaluate(language => {
        const key = 'codex-switch.web.language.v1';
        localStorage.setItem(key, language);
        window.dispatchEvent(new StorageEvent('storage', { key, newValue: language }));
      }, locale);
      const modal = page.getByRole('dialog', { name: title });
      await expect(modal).toBeVisible();
      await expect(modal).not.toContainText('client.androidDisplay.');
      await expect(modal.getByRole('listitem')).toHaveCount(3);
      expect(await modal.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
      if (locale !== 'zh' && locale !== 'unknown') await shot('locale-' + locale);
    }
  } finally { await context.setOffline(false); }
  await cancel.click();
  await expect(dialog).toHaveCount(0);
}

async function switchApps(page: Page, shot: Shot) {
  const { button, canvas, tabs } = selectors(page);
  await startApp(page, second);
  await expect(tabs).toHaveCount(2);
  const other = await openEditor(page);
  await expect(other.list.getByRole('listitem')).toHaveCount(1);
  await expect(other.trigger(1)).toHaveText('鼠标中键');
  await other.trigger(1).click();
  await page.keyboard.press('q');
  await expect(other.trigger(1)).toHaveText('Q');
  await other.save.click();
  await expect(other.dialog).toHaveCount(0);
  await tabs.first().click();
  await expect(canvas).toHaveAttribute('aria-label', 'ScaleGestureDetector', { timeout: 18_000 });
  await button('关闭ScaleGestureDetector').click();
  await expect(tabs).toHaveCount(1);
  await frame(page);
  await openEditor(page);
  await expect(other.trigger(1)).toHaveText('Q');
  await expect(other.list.getByRole('listitem')).toHaveCount(1);
  await shot('second-app');
  await other.cancel.click();
  await expect(other.dialog).toHaveCount(0);
}

async function persistence(page: Page, shot: Shot, bridge: Bridge) {
  const { canvas } = selectors(page);
  await switchApps(page, shot);
  await startApp(page, first);
  const { trigger, dialog, reset, save } = await openEditor(page);
  await expect(trigger(1)).toHaveText('鼠标中键');
  await expect(trigger(2)).toHaveText('Q');
  await expect(trigger(3)).toHaveText('W');
  await shot('restored');
  await trigger(2).click({ button: 'right' });
  await expect(trigger(2)).toHaveText('鼠标右键');
  await save.click();
  await expect(dialog).toHaveCount(0);
  await canvas.hover();
  await page.mouse.down({ button: 'right' });
  await expect.poll(() => marker(canvas, .75, .72)).toBe('held');
  await page.mouse.up({ button: 'right' });
  await expect.poll(() => marker(canvas, .75, .72)).toBe('none');
  await openEditor(page);
  await reset.click();
  await save.click();
  await expect(dialog).toHaveCount(0);
  const initial = bridge.calls.length;
  await page.keyboard.press('w');
  await expect.poll(() => bridge.calls.slice(initial).flatMap(req => req.action === 'input' ? req.events : []))
    .toEqual([true, false].map(down => ({ kind: 'key', code: 51, down, meta: 0 })));
  const restored = await openEditor(page);
  await expect(restored.list.getByRole('listitem')).toHaveCount(1);
  await expect(restored.trigger(1)).toHaveText('鼠标中键');
  await restored.cancel.click();
}

for (const mode of modes) for (const layout of layouts) {
  const name = mode + '-' + layout.suffix;
  test(name + ' Android app key mappings', async ({ page, context }) => {
    test.skip(!fixture, 'Run the isolated Android gesture fixture with --keymap.');
    page.setDefaultTimeout(16_000);
    const server = await relay(context);
    const bridge = deviceBridge();
    const shot = capture(page, 'keymap-' + name);
    try {
      await dashboard(page, bridge, server.endpoint, { mode, ...layout });
      await openPanel(page, mode);
      await startApp(page, first);
      await defaults(page, bridge, shot);
      await configure(page, shot);
      await exercise(page, shot);
      await checkList(page, shot);
      if (layout.suffix === 'dark-default') await pauseAndResume(page, shot, bridge);
      if (layout.suffix === 'light-large' || layout.suffix === 'dark-default') await detached(page, name);
      if (layout.suffix === 'light') await persistence(page, shot, bridge);
      if (layout.suffix === 'dark') await languages(page, shot);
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
