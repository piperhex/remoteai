import { expect, test, type Page } from '@playwright/test';
import type { AppPage, DisplayRequest, HostState, Session } from '../../../shared/android-display/protocol';
import { dashboard, deviceBridge, layouts, relay, type Bridge } from './android-display-host';
import { first, frame, openPanel, second, selectors, waitForPopup } from './android-display-checks';

test.skip(!process.env.REMOTEAI_ANDROID_SERIAL || first !== 'com.google.android.calculator'
  || second !== 'com.google.android.deskclock', 'Select a test phone with Google Calculator and Clock.');

// Keep the USB transport intact. Only the discovery feed loses the original displays.
// A successful recovery requires real restart replies, new IDs and decoded Android frames.
function connection(bridge: Bridge) {
  const lost = new Set<string>();
  let offline = false;
  const request = async (input: DisplayRequest, owner?: string) => {
    const reply = await bridge.request(input, owner);
    if (input.action === 'apps') {
      // Keep personal apps out of the screenshot set.
      const page = reply as AppPage;
      while (page.apps.length < page.total) {
        const next = await bridge.request({ ...input, offset: page.apps.length }, owner) as AppPage;
        if (!next.apps.length) break;
        page.apps.push(...next.apps);
      }
      const apps = page.apps.filter(app => app.removable === false || [first, second].includes(app.package));
      return { ...page, apps, total: apps.length };
    }
    if (input.action !== 'state') return reply;
    const state = reply as HostState;
    for (const device of state.devices) {
      device.name = 'Android USB';
      if (offline) device.status = 'offline';
    }
    for (const session of state.sessions) if (lost.has(session.id)) session.connected = false;
    return state;
  };
  return { request, bridge, disconnect: (sessions: Session[]) => {
    offline = true;
    sessions.forEach(tab => lost.add(tab.id));
  }, reconnect: () => { offline = false; } };
}

function picker(page: Page) {
  const trigger = selectors(page).button('打开应用');
  const dialog = page.getByRole('dialog', { name: '打开应用' });
  const filter = (name: string) => dialog.getByRole('button', { name, exact: true });
  const list = dialog.getByRole('list');
  const search = dialog.getByRole('textbox', { name: '搜索应用' });
  const row = (id: string) => list.locator('[data-package="' + id + '"]');
  const open = async () => {
    await trigger.click();
    await waitForPopup(dialog);
    expect(await dialog.evaluate(el => {
      const box = el.getBoundingClientRect();
      return box.left >= 6 && box.right <= innerWidth - 6 && box.bottom <= innerHeight;
    })).toBe(true);
    await expect(search).toBeFocused();
    await expect(list).toHaveAttribute('aria-busy', 'false', { timeout: 25_000 });
    for (const name of ['全部', '收藏', '最近']) await expect(filter(name)).toBeVisible();
    await expect(filter('运行中')).toHaveCount(0);
    await expect(filter('全部')).toHaveAttribute('aria-pressed', 'true');
  };
  return { dialog, trigger, list, search, row, open, filter };
}

type Shot = (page: Page, state: string) => Promise<void>;
async function checkList(page: Page, shot: Shot, window: string) {
  const { list, row, filter, search } = picker(page);
  const metrics = await list.evaluate(el => ({
    total: el.scrollHeight, height: el.clientHeight, track: el.offsetWidth - el.clientWidth,
    edge: el.parentElement!.getBoundingClientRect().right - el.getBoundingClientRect().right,
    thumb: getComputedStyle(el, '::-webkit-scrollbar-thumb').minHeight,
    buttons: getComputedStyle(el, '::-webkit-scrollbar-button').display,
  }));
  expect(metrics.total).toBeGreaterThan(metrics.height);
  expect(metrics).toMatchObject({ track: 8, edge: 0, thumb: '36px', buttons: 'none' });
  await list.hover();
  await shot(page, window + '-all');
  await page.mouse.wheel(0, metrics.total);
  await expect.poll(() => list.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThan(2);
  await shot(page, window + '-end');
  await filter('收藏').click();
  await expect(row(first)).toBeVisible();
  await expect(list.getByRole('listitem')).toHaveCount(1);
  const fits = await list.evaluate(el => el.scrollHeight === el.clientHeight && el.offsetWidth === el.clientWidth);
  expect(fits).toBe(true);
  await shot(page, window + '-favorites');
  await filter('最近').click();
  if (window === 'main') await expect(list.getByRole('status')).toContainText('最近打开');
  else await expect(row(first)).toBeVisible();
  await filter('全部').click();
  await search.fill(window === 'main' ? 'calculator' : 'deskclock');
  const caret = (node: HTMLElement) => getComputedStyle(node).caretColor;
  expect(await search.evaluate(caret)).not.toBe('rgba(0, 0, 0, 0)');
  expect(await filter('全部').evaluate(caret)).toBe('rgba(0, 0, 0, 0)');
  await expect(search).toBeFocused();
  await shot(page, window + '-search');
}

async function openApps(page: Page, shot: Shot) {
  const { tabs, row, search, button } = selectors(page);
  await search.fill(first);
  await row(first).click({ button: 'right', timeout: 25_000 });
  await page.getByRole('menuitem', { name: '添加收藏' }).click();
  await button('运行中').click();
  const main = picker(page);
  await main.open();
  await checkList(page, shot, 'main');
  await main.row(first).getByRole('button').click();
  await expect(main.dialog).toBeHidden();
  await expect(search).toHaveValue(first);
  await expect(button('运行中')).toHaveAttribute('aria-pressed', 'true');
  await frame(page);
  await page.waitForTimeout(600);
  await shot(page, 'main-opened');
  await main.open();
  await main.filter('收藏').click();
  await shot(page, 'main-active-picker');
  await page.keyboard.press('Escape');
  await expect(main.dialog).toBeHidden();
  await tabs.first().click({ button: 'right' });
  const popup = page.waitForEvent('popup');
  await page.getByRole('menuitem', { name: '移动到新窗口' }).click();
  const guest = await popup;
  guest.setDefaultTimeout(15_000);
  await expect(tabs).toHaveCount(0, { timeout: 18_000 });
  await frame(guest);
  await guest.setViewportSize({ width: 460, height: 720 });
  const detached = picker(guest);
  await detached.open();
  await checkList(guest, shot, 'detached');
  await detached.row(second).getByRole('button').click();
  await expect(selectors(guest).tabs).toHaveCount(2, { timeout: 18_000 });
  await expect(selectors(guest).tabs.last()).toHaveAttribute('aria-selected', 'true');
  const strip = guest.getByRole('tablist');
  await expect.poll(() => strip.evaluate(node => node.scrollWidth - node.clientWidth)).toBe(0);
  await expect(detached.trigger).toBeInViewport({ ratio: 1 });
  await expect(tabs).toHaveCount(0);
  await frame(guest);
  await guest.waitForTimeout(600);
  await shot(guest, 'detached-opened');
  return guest;
}

async function switchApps(main: Page, guest: Page, shot: Shot) {
  const pickerMain = picker(main);
  const { tabs } = selectors(guest);
  await pickerMain.open();
  await pickerMain.filter('最近').click();
  await expect(pickerMain.list.getByRole('listitem').first()).toHaveAttribute('data-package', second);
  await shot(main, 'main-recent');
  await pickerMain.row(first).getByRole('button').click();
  await expect(tabs.first()).toHaveAttribute('aria-selected', 'true');
  await frame(guest);
  const popup = picker(guest);
  await popup.open();
  await popup.filter('最近').click();
  await expect(popup.list.getByRole('listitem').first()).toHaveAttribute('data-package', first);
  await shot(guest, 'detached-recent');
  await guest.keyboard.press('Escape');
  await expect(popup.dialog).toBeHidden();
  await expect(popup.trigger).toBeFocused();
  await popup.open();
  await popup.search.fill(second);
  await popup.search.press('ArrowDown');
  await expect(popup.row(second).getByRole('button')).toBeFocused();
  await guest.keyboard.press('Enter');
  await expect(popup.dialog).toBeHidden();
  await expect(tabs.last()).toHaveAttribute('aria-selected', 'true');
  await frame(guest);
}

async function splitWindows(main: Page, guest: Page, shot: Shot) {
  await selectors(guest).tabs.first().click({ button: 'right' });
  const toMain = guest.getByRole('menuitem', { name: '移回主页面' });
  await waitForPopup(guest.getByRole('menu'));
  await toMain.click();
  await expect(selectors(main).tabs).toHaveCount(1, { timeout: 18_000 });
  await expect(selectors(guest).tabs).toHaveCount(1);
  await frame(main);
  await frame(guest);
  const popup = picker(guest);
  await popup.open();
  await popup.filter('最近').click();
  await popup.row(first).getByRole('button').click();
  await expect(popup.dialog).toBeHidden();
  await expect(selectors(guest).panel.getByRole('alert')).toHaveCount(0);
  await shot(main, 'main-split');
}

async function recovery(main: Page, guest: Page, host: ReturnType<typeof connection>, shot: Shot) {
  const { bridge } = host;
  const before = (await bridge.state()).sessions;
  expect(before).toHaveLength(2);
  expect(bridge.calls.filter(request => request.action === 'open')).toHaveLength(2);
  const { tabs } = selectors(guest);
  const order = await tabs.allTextContents();
  const split = order.length === 1;
  host.disconnect(before);
  await expect(selectors(guest).button('重启会话')).toBeVisible({ timeout: 15_000 });
  if (split) {
    await expect(selectors(main).button('重启会话')).toBeVisible();
    await shot(main, 'main-offline');
  }
  await shot(guest, 'detached-offline');
  expect(bridge.calls.filter(request => request.action === 'restart')).toHaveLength(0);
  host.reconnect();
  await expect.poll(() => bridge.calls.filter(call => call.action === 'restart').length,
    { timeout: 30_000 }).toBe(2);
  await frame(guest);
  await guest.waitForTimeout(600);
  if (split) {
    await frame(main);
    await shot(main, 'main-reconnected');
  }
  const after = (await bridge.state()).sessions;
  expect(after.map(s => s.config)).toEqual(before.map(s => s.config));
  expect(after.every(s => s.connected && !before.some(old => old.id === s.id))).toBe(true);
  expect(await tabs.allTextContents()).toEqual(order);
  await expect(tabs.last()).toHaveAttribute('aria-selected', 'true');
  await expect(selectors(main).tabs).toHaveCount(split ? 1 : 0);
  await shot(guest, 'detached-reconnected');
  if (split) return;
  await tabs.first().click();
  await frame(guest);
  await shot(guest, 'detached-background-restored');
}

for (const mode of ['local', 'remote', 'web'] as const) for (const layout of layouts) {
  const name = mode + '-' + layout.suffix;
  test(name + ' launches Android apps in place and restores the disconnected phone', async ({ page, context }) => {
    test.setTimeout(180_000);
    page.setDefaultTimeout(15_000);
    const server = await relay(context);
    const bridge = deviceBridge();
    const host = connection(bridge);
    const shot: Shot = async (target, state) => {
      await target.screenshot({ path: '../../.artifacts/android-reconnect/screens/' + name + '-' + state + '.png',
        animations: 'disabled', caret: 'initial' });
    };
    try {
      await dashboard(page, host, server.endpoint, { mode, ...layout });
      await openPanel(page, mode);
      const guest = await openApps(page, shot);
      await test.step('select apps across windows and with the keyboard', () => switchApps(page, guest, shot));
      if (layout.large) await test.step('move one tab back to the main window', () => splitWindows(page, guest, shot));
      await test.step('restore both displays after reconnect', () => recovery(page, guest, host, shot));
    } catch (error) {
      bridge.report();
      throw error;
    } finally {
      await page.close();
      await server.close();
      await bridge.close();
    }
  });
}
