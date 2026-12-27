import { expect, test, type Locator, type Page } from '@playwright/test';
import type { DisplayRequest } from '../../../shared/android-display/protocol';
import { dashboard, layouts, relay, type Mode } from './android-display-host';
import { capture, openPanel, selectors } from './android-display-checks';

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
