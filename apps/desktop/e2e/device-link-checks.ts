import { expect, type Locator, type Page, type TestInfo } from '@playwright/test';
import { checkDeviceLinks, checkUnlinkedDevice, openDeviceDisconnect, waitForPicker }
  from '../../../shared/testing/phonePicker.mts';

export async function chooseHost(page: Page, name: string) {
  await page.getByRole('button', { name: /^切换主机：/ }).click();
  await page.getByRole('menu', { name: '主机列表' }).getByRole('menuitemradio', { name: new RegExp(name) }).click();
  // Retained workspaces can briefly show both popovers during the host transition.
  await expect(page.getByRole('menu', { name: '主机列表' }).filter({ visible: true })).toHaveCount(0);
}

export async function checkRetainedPhone(page: Page, info: TestInfo, host: string) {
  const trigger = page.getByRole('button', { name: '切换主机：' + host, exact: true });
  const menu = page.getByRole('menu', { name: '主机列表' });
  const phone = menu.getByRole('menuitem', { name: '为 Pixel 9 选择操作电脑' });
  const operator = menu.getByRole('menuitemradio', { name: new RegExp(host) });
  const capture = (state: string) => page.locator('.ant-popover:visible').filter({ has: menu }).screenshot({
    path: info.outputPath('phone-' + state + '.png'), animations: 'disabled', caret: 'initial',
  });
  await trigger.click();
  await waitForPicker(phone);
  await expect(operator).toHaveAttribute('aria-checked', 'true');
  await expect(phone).toHaveAttribute('data-device-link', 'true');
  await expect(menu.locator('[data-device-link]').first()).toContainText('Pixel 9');
  await expect(menu.getByRole('menuitem', { name: /为 测试手机/ })).toHaveAttribute('data-device-link', 'false');
  await capture('bound-to-pc');
  const detach = await openDeviceDisconnect(phone, host === '本地' ? 'touch' : 'click');
  await detach.click();
  await expect(trigger).toBeVisible();
  await expect(phone).toHaveAttribute('data-device-link', 'false');
  await expect(phone).toBeFocused();
  await expect(operator).toHaveAttribute('aria-checked', 'true');
  if (host !== '本地') await expect(operator).toHaveAttribute('data-device-link', 'true');
  await capture('released-from-pc');
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
}

async function showConnection(row: Locator, connected: boolean) {
  await waitForPicker(row);
  await row.scrollIntoViewIfNeeded();
  await expect(row).toBeInViewport({ ratio: 1 });
  await expect(row).toHaveAttribute('data-device-link', String(connected));
}

async function checkRemainingHost(menu: Locator, info: TestInfo) {
  const page = menu.page();
  const office = menu.getByRole('menuitemradio', { name: /Office PC/ });
  await expect(office).toHaveAttribute('data-device-link', 'false');
  await showConnection(menu.getByRole('menuitemradio', { name: /Home PC/ }), true);
  await checkDeviceLinks(menu, ['Home PC']);
  await page.locator('.ant-popover:visible').filter({ has: menu }).screenshot({
    path: info.outputPath('desktop-host-picker.png'), animations: 'disabled', caret: 'initial',
  });
  const search = page.getByRole('textbox', { name: '搜索电脑或手机' });
  await search.fill('PC');
  await expect(menu.locator('button').first()).toContainText('Home PC');
  await expect(office).toBeVisible();
  await search.clear();
}

export async function checkDeviceDisconnects(page: Page, info: TestInfo, clientCount: () => number) {
  const trigger = page.getByRole('button', { name: /^切换主机：/ });
  const menu = page.getByRole('menu', { name: '主机列表' });
  const office = menu.getByRole('menuitemradio', { name: /Office PC/ });
  const home = menu.getByRole('menuitemradio', { name: /Home PC/ });
  const capture = (name: string) => page.screenshot({ path: info.outputPath(name + '.png'),
    animations: 'disabled', caret: 'initial' });
  const connected = page.locator('.gui-remote-workspace:visible .chat-connection-status');
  await chooseHost(page, 'Office PC');
  await expect(connected).toContainText(/P2P|Relay/, { timeout: 20_000 });
  await trigger.click();
  await waitForPicker(office);
  await checkDeviceLinks(menu, ['Office PC']);
  await expect(menu.locator('button').first()).toContainText('本地');
  await checkUnlinkedDevice(home);
  await home.click();
  await expect(connected).toContainText(/P2P|Relay/, { timeout: 20_000 });
  await expect.poll(clientCount).toBe(4);
  const draft = page.getByRole('textbox', { name: '聊天消息', exact: true });
  await draft.fill('家庭电脑的草稿');
  await trigger.click();
  await showConnection(home, true);
  await checkDeviceLinks(menu, ['Office PC', 'Home PC']);
  await capture('desktop-remote-connected');
  const action = await openDeviceDisconnect(office, 'click');
  await capture('desktop-remote-background-menu');
  await action.click();
  await expect.poll(clientCount).toBe(3);
  await expect(trigger).toHaveAccessibleName(/Home PC/);
  if (!(await menu.isVisible())) await trigger.click();
  await checkRemainingHost(menu, info);
  await capture('desktop-remote-background-disconnected');

  await menu.getByRole('menuitemradio', { name: /本地/ }).click();
  await disconnectFromLocal(page, capture);
  await expect.poll(clientCount).toBe(2);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await chooseHost(page, 'Home PC');
  await expect(connected).toContainText(/P2P|Relay/, { timeout: 20_000 });
  await expect(draft).toHaveValue('家庭电脑的草稿');
  await trigger.click();
  const current = await openDeviceDisconnect(home, 'keyboard');
  await capture('desktop-remote-current-menu');
  await current.click();
  await expect.poll(clientCount).toBe(2);
  await expect(trigger).toHaveAccessibleName('切换主机：本地');
  await trigger.click();
  await showConnection(home, false);
  await capture('desktop-local-disconnected');
}

async function disconnectFromLocal(page: Page, capture: (name: string) => Promise<unknown>) {
  await page.getByRole('button', { name: /^切换 GUI 账户：/ }).click();
  await page.getByRole('button', { name: '切换设备', exact: true }).click();
  const devices = page.getByRole('region', { name: '设备列表' });
  const background = devices.getByRole('button', { name: /Home PC/ });
  await checkDeviceLinks(devices, ['Home PC']);
  const localMenu = await openDeviceDisconnect(background, 'touch');
  await capture('desktop-local-background-menu');
  await localMenu.click();
}
