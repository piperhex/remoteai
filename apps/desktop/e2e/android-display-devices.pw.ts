import { expect, test, type Page } from '@playwright/test';
import type { AndroidDevice, DeviceAction, DisplayRequest, HostState } from '../../../shared/android-display/protocol';
import { dashboard, layouts, relay, type Mode } from './android-display-host';
import { capture, openPanel, selectors } from './android-display-checks';

test.use({ actionTimeout: 12_000 });

const pairingAddress = '192.168.1.8:37001';
const endpoint = '192.168.1.8:38002';
const usb: AndroidDevice = { name: 'Android USB', serial: 'demo-usb', status: 'unauthorized', wifi: false };
const wireless: AndroidDevice = { name: 'Android Wi-Fi', serial: endpoint, status: 'online', wifi: true };

// This suite cannot start adb. Only the separate, explicitly opted-in application suite uses a Rust host.
function connections() {
  const state: HostState = { devices: [], sessions: [], deviceError: 'client.androidDisplay.adbMissing' };
  const actions: DeviceAction[] = [];
  const request = async (input: DisplayRequest) => {
    switch (input.action) {
      case 'state': return state;
      case 'apps': return { apps: [], total: 0 };
      case 'pair': break;
      case 'connect': state.devices = [usb, wireless]; break;
      case 'disconnect': state.devices = [usb]; break;
      default: throw new Error('Unexpected Android display request ' + input.action);
    }
    actions.push(input);
    return {};
  };
  return { state, actions, request };
}

type Shot = ReturnType<typeof capture>;

async function checkAvailability(page: Page, host: ReturnType<typeof connections>, shot: Shot) {
  const { button, panel } = selectors(page);
  // The remote desktop handshake must finish before the first ADB status can arrive.
  await expect(button('管理连接')).toBeEnabled({ timeout: 25_000 });
  await expect(panel.getByRole('alert')).toContainText('Android SDK');
  await shot('missing');
  host.state.deviceError = null;
  await panel.getByRole('alert').getByRole('button', { name: '重试' }).click({ timeout: 4_000 });
  await expect(panel.getByRole('alert')).toHaveCount(0);
  await expect(button('添加设备')).toBeVisible();
  await shot('unplugged');
  host.state.devices = [usb];
  await button('刷新设备和应用').click();
  await expect(button('选择 Android 设备')).toContainText('请在手机上允许调试');
  await shot('authorize');
  host.state.devices = [{ ...usb, status: 'offline' }];
  await button('刷新设备和应用').click();
  await expect(button('选择 Android 设备')).toContainText('设备已离线');
  await shot('offline');
}

async function checkWireless(page: Page, shot: Shot) {
  const { button } = selectors(page);
  await button('管理连接').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('button', { name: '断开连接' })).toHaveCount(0);
  await dialog.getByText('配对', { exact: true }).click();
  const address = dialog.getByPlaceholder('192.168.1.8:37541');
  await address.fill(pairingAddress);
  const pin = dialog.locator('input[inputmode=numeric]');
  await pin.fill('01234');
  const pair = dialog.getByRole('button', { name: '配对', exact: true });
  await expect(pair).toBeDisabled();
  await pin.fill('012345');
  await pair.click();
  await expect(dialog.getByRole('status')).toContainText('配对成功');
  await expect(address).toHaveValue('');
  await expect(pin).toHaveCount(0);
  await shot('paired');
  await address.fill(endpoint);
  const connect = dialog.getByRole('button', { name: '连接', exact: true });
  await expect(connect).toHaveAttribute('aria-busy', 'false');
  await expect(connect).toBeEnabled();
  await connect.click();
  await expect(dialog).toHaveCount(0);
  await expect(button('选择 Android 设备')).toContainText('Wi-Fi 已连接');
  await shot('wireless');
  await button('管理连接').click();
  await dialog.getByRole('button', { name: '断开连接' }).click();
  await expect(dialog).not.toContainText(endpoint);
  await dialog.locator('.ant-modal-close').click();
  await expect(button('选择 Android 设备')).toContainText(usb.name);
}

for (const mode of ['local', 'remote', 'web'] as Mode[]) for (const layout of layouts) {
  const prefix = 'devices-' + mode + '-' + layout.suffix;
  test(prefix + ' Android connection management', async ({ page, context }) => {
    const server = await relay(context);
    const host = connections();
    const shot = capture(page, prefix);
    try {
      await dashboard(page, host, server.endpoint, { mode, ...layout });
      await openPanel(page, mode);
      await checkAvailability(page, host, shot);
      await checkWireless(page, shot);
      expect(host.actions).toEqual([
        { action: 'pair', address: pairingAddress, code: '012345' },
        { action: 'connect', address: endpoint },
        { action: 'disconnect', serial: endpoint },
      ]);
      expect(context.pages()).toHaveLength(mode === 'local' ? 1 : 2);
    } catch (error) {
      if (!page.isClosed()) {
        await page.screenshot({ path: test.info().outputPath('connections.png'), caret: 'initial' });
      }
      throw error;
    } finally {
      await page.close();
      await server.close();
    }
  });
}
