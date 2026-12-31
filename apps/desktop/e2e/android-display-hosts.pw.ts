import { expect, test, type Locator, type Page } from '@playwright/test';
import type { DisplayRequest } from '../../../shared/android-display/protocol';
import { dashboard, layouts, relay, type Mode } from './android-display-host';
import { capture, openPanel, selectors, waitForPopup } from './android-display-checks';

test.use({ actionTimeout: 12_000 });
type Shot = ReturnType<typeof capture>;

async function request(input: DisplayRequest) {
  const phone = { serial: 'test-usb', name: 'Android USB', status: 'online', wifi: false };
  if (input.action === 'state') return { devices: [phone], sessions: [] };
  if (input.action === 'apps') return { apps: [], total: 0 };
  throw new Error('Unexpected display operation ' + input.action);
}

function picker(page: Page) {
  const trigger = selectors(page).button('选择电脑');
  const list = page.getByRole('menu', { name: '选择电脑' });
  const input = page.getByRole('textbox', { name: '搜索主机' });
  const selected = list.getByRole('menuitemradio', { checked: true });
  return { trigger, list, input, selected };
}

function navigation(page: Page, mode: Mode) {
  const nav = page.locator(mode === 'web' ? '.desktop-sidebar' : '.app-sidebar');
  return (name: string) => nav.getByRole('button', { name, exact: true }).click({ timeout: 45_000 });
}

async function selectDisplayHost(page: Page, name: string) {
  const { trigger, list } = picker(page);
  await trigger.click();
  await list.getByRole('menuitemradio', { name: name === '本机' ? name : name + ' 在线', exact: true }).click();
  await expect(trigger).toContainText(name);
}

async function checkDisplayHost(page: Page, name: string, shot: Shot, state: string) {
  const { entry, button } = selectors(page);
  await entry.click();
  const { trigger, list, selected, input } = picker(page);
  await expect(trigger).toContainText(name);
  if (name === 'Home PC') await expect(button('添加设备')).toBeEnabled({ timeout: 25_000 });
  else await expect(button('选择 Android 设备')).toContainText('Android USB', { timeout: 25_000 });
  await trigger.click();
  await expect(input).toBeFocused();
  await expect(selected).toHaveAccessibleName(name === '本机' ? name : name + ' 在线');
  await waitForPopup(list);
  await shot(state);
  await page.keyboard.press('Escape');
}

async function switchHubFromLocal(page: Page, shot: Shot) {
  // A fresh local host without a CLI offers the device list in the account menu.
  await page.getByRole('button', { name: /^切换 GUI 账户：/ }).click();
  await page.getByRole('button', { name: '切换设备', exact: true }).click();
  const menu = page.getByRole('region', { name: '设备列表' });
  await expect(menu.getByRole('button', { name: /本机/ })).toHaveAttribute('aria-pressed', 'true');
  await waitForPopup(menu);
  await shot('hub-local');
  await menu.getByRole('button', { name: /Home PC/ }).click();
  await expect(page.getByRole('button', { name: '切换主机：Home PC' })).toBeVisible({ timeout: 20_000 });
}

for (const mode of ['local', 'remote', 'web'] as const) {
  test('independent ' + mode + ' Android host survives navigation and reload', async ({ page, context }) => {
    const server = await relay(context);
    const shot = capture(page, 'independent-' + mode);
    const navigate = navigation(page, mode);
    const hubName = mode === 'web' ? 'Office PC' : 'Home PC';
    const hubHost = page.getByRole('button', { name: '切换主机：' + hubName, exact: true });
    const draft = page.getByRole('textbox', { name: '聊天消息', exact: true });
    const message = '整理今天的会议记录';
    const host = { local: '本机', remote: 'Office PC', web: 'Home PC' }[mode];
    try {
      await dashboard(page, { request }, server.endpoint, { mode,
        dark: mode === 'remote', large: mode === 'remote', manyHosts: true });
      await selectors(page).entry.click();
      await selectDisplayHost(page, mode === 'remote' ? 'Office PC' : 'Home PC');
      await navigate('Agent Hub');
      if (mode !== 'web') await switchHubFromLocal(page, shot);
      await expect(hubHost).toBeVisible({ timeout: 20_000 });
      await expect(page.getByRole('button', { name: /^模型与推理强度/ })).toContainText('测试模型', { timeout: 25_000 });
      await draft.fill(message, { timeout: 25_000 });
      await navigate('发现');
      if (mode === 'local') {
        await selectors(page).entry.click();
        await selectDisplayHost(page, host);
        await navigate('发现');
      }
      await checkDisplayHost(page, host, shot, 'returned');
      await navigate('Agent Hub');
      await expect(draft).toHaveValue(message);
      await hubHost.click();
      const menu = page.getByRole('menu', { name: '主机列表' });
      await expect(menu.getByRole('menuitemradio', { checked: true })).toContainText(hubName);
      await waitForPopup(menu);
      await shot('hub-unchanged');
      await page.reload();
      await navigate('发现');
      await checkDisplayHost(page, host, shot, 'reloaded');
      if (mode === 'web') {
        await navigate('Agent Hub');
        await expect(hubHost).toBeVisible();
      }
    } finally {
      await page.close();
      await server.close();
    }
  });
}

test('restored Android host receives setup while Agent Hub uses another computer', async ({ page, context }) => {
  const server = await relay(context);
  const shot = capture(page, 'independent-setup');
  const navigate = navigation(page, 'remote');
  let installs = 0;
  const office = async (input: DisplayRequest) => {
    if (input.action === 'installAdb') { installs++; return {}; }
    if (!installs && input.action === 'state') {
      return { devices: [], sessions: [], deviceError: 'client.androidDisplay.adbMissing', adbInstall: 'available' };
    }
    return request(input);
  };
  try {
    await dashboard(page, { request: office }, server.endpoint,
      { mode: 'remote', dark: false, large: false, manyHosts: true });
    const { entry, panel, button } = selectors(page);
    await entry.click();
    await selectDisplayHost(page, 'Office PC');
    await navigate('Agent Hub');
    await switchHubFromLocal(page, shot);
    await navigate('发现');
    await entry.click();
    await expect(panel).toContainText('「Office PC」', { timeout: 25_000 });
    await shot('office');
    await button('一键安装 ADB').click();
    await expect(button('选择 Android 设备')).toContainText('Android USB', { timeout: 25_000 });
    expect(installs).toBe(1);
    await navigate('Agent Hub');
    await expect(page.getByRole('button', { name: '切换主机：Home PC' })).toBeVisible();
  } finally {
    await page.close();
    await server.close();
  }
});

async function checkPosition(page: Page, mode: Mode, large: boolean) {
  const { trigger, list, input, selected } = picker(page);
  await trigger.click();
  await expect(input).toBeFocused();
  await expect(trigger).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(list.getByRole('menuitemradio', { name: 'Offline PC 离线' })).toBeDisabled();
  await expect(list.getByRole('menuitemradio', { name: '本机' })).toHaveCount(mode === 'web' ? 0 : 1);
  await expect(selected).toHaveAccessibleName(mode === 'local' ? '本机' : 'Office PC 在线');
  if (mode !== 'local') await expect(selected).toContainText('192.168.0.20');
  const anchor = (await trigger.boundingBox())!;
  const panel = await list.evaluate(el => el.parentElement!.getBoundingClientRect().toJSON());
  expect(panel.top - anchor.y - anchor.height).toBeGreaterThanOrEqual(0);
  expect(panel.top - anchor.y - anchor.height).toBeLessThan(16);
  expect(Math.abs(panel.right - anchor.x - anchor.width)).toBeLessThan(2);
  expect(panel.left).toBeGreaterThan(0);
  expect(panel.bottom).toBeLessThan(page.viewportSize()!.height);
  const caret = (el: HTMLElement) => getComputedStyle(el).caretColor;
  expect(await selected.evaluate(caret)).toBe('rgba(0, 0, 0, 0)');
  expect(await input.evaluate(caret)).not.toBe('rgba(0, 0, 0, 0)');
  const size = (el: HTMLElement) => getComputedStyle(el).fontSize;
  const body = await selectors(page).panel.evaluate(size);
  const standard = mode === 'web' ? 14 : 12;
  if (large) expect(parseFloat(body)).toBeGreaterThan(standard);
  else expect(body).toBe(standard + 'px');
  expect(await selected.evaluate(size)).toBe(body);
  expect(await input.evaluate(size)).toBe(body);
}

async function checkScroll(page: Page, list: Locator, shot: Shot) {
  const metrics = await list.evaluate((el: HTMLElement) => ({
    height: el.clientHeight, total: el.scrollHeight, width: getComputedStyle(el, '::-webkit-scrollbar').width,
    color: getComputedStyle(el).scrollbarColor, track: el.offsetWidth - el.clientWidth,
    buttons: getComputedStyle(el, '::-webkit-scrollbar-button').display,
    thumb: getComputedStyle(el, '::-webkit-scrollbar-thumb').minHeight,
    edge: el.parentElement!.getBoundingClientRect().right - el.getBoundingClientRect().right,
  }));
  expect(metrics.total).toBeGreaterThan(metrics.height);
  expect(metrics).toMatchObject({ width: '8px', color: 'auto', track: 8, buttons: 'none', thumb: '36px', edge: 0 });
  await shot('open');
  await list.hover();
  await page.mouse.wheel(0, metrics.total);
  await expect.poll(() => list.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThan(2);
  await expect(list.getByRole('menuitemradio').last()).toBeInViewport({ ratio: .99 });
  await shot('end');
}

async function checkSearch(page: Page, shot: Shot) {
  const { trigger, list, input } = picker(page);
  await input.fill('192.168.0.20');
  const result = list.getByRole('menuitemradio');
  await expect(result).toHaveAccessibleName('Office PC 在线');
  expect(await list.evaluate((el: HTMLElement) => el.offsetWidth - el.clientWidth)).toBe(0);
  await shot('filter');
  await input.fill('unknown-host');
  await expect(list.getByRole('status')).toContainText('没有找到匹配的主机');
  await shot('empty');
  await page.getByRole('button', { name: '刷新主机列表' }).click();
  await expect(input).toHaveValue('unknown-host');
  await input.fill('home');
  await input.press('ArrowDown');
  await expect(result).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(list).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await trigger.tap();
  await expect(input).toBeFocused();
  await expect(input).toHaveValue('');
  await trigger.click();
  await expect(list).toHaveCount(0);
  await trigger.click();
  await expect(input).toBeFocused();
  await selectors(page).panel.getByRole('status').last().click();
  await expect(list).toHaveCount(0);
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
}

for (const mode of ['local', 'remote', 'web'] as Mode[]) for (const layout of layouts) {
  const prefix = 'hosts-' + mode + '-' + layout.suffix;
  test(prefix + ' choose the Android display computer from the sidebar', async ({ page, context }) => {
    const server = await relay(context);
    const shot = capture(page, prefix);
    try {
      await dashboard(page, { request }, server.endpoint, { mode, ...layout, manyHosts: true });
      await openPanel(page, mode);
      await expect(selectors(page).button('选择 Android 设备')).toContainText('USB 已连接', { timeout: 25_000 });
      await checkPosition(page, mode, layout.large);
      const { trigger, input, list } = picker(page);
      await checkScroll(page, list, shot);
      await checkSearch(page, shot);
      await trigger.press('Enter');
      await expect(input).toBeFocused();
      await input.fill(mode === 'remote' ? '本机' : 'Home PC');
      await input.press('ArrowDown');
      await page.keyboard.press('Enter');
      await expect(list).toHaveCount(0);
      await expect(trigger).toContainText(mode === 'remote' ? '本机' : 'Home PC');
      await expect(selectors(page).button('添加设备')).toBeEnabled({ timeout: 25_000 });
      await shot('switched');
    } finally {
      await page.close();
      await server.close();
    }
  });
}
