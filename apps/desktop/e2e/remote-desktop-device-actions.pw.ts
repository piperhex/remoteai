import { expect, test } from '@playwright/test';
import { checkDirectoryActions, directoryComputers } from '../../web/e2e/remote-desktop-device-checks';

for (const remote of [false, true]) {
  test(`manage computers in ${remote ? 'remote' : 'local'} desktop mode`, async ({ page }, info) => {
    const commands: string[] = [];
    await page.exposeFunction('recordDirectoryAction', (event: string) => commands.push(event));
    await page.addInitScript(devices => {
      let office = 'on';
      Object.assign(window, { desktopComputers: devices, __TAURI_INTERNALS__: {
        async invoke(command: string, args: { deviceId: string; action: string }) {
          if (command !== 'cloud_device_action') return;
          const { deviceId, action } = args;
          if (action === 'screenStatus') return { state: deviceId === 'office' ? office : 'off' };
          await (window as Window & { recordDirectoryAction(event: string): Promise<void> })
            .recordDirectoryAction(`${deviceId}/${action}`);
          if (action === 'screenOn' || action === 'screenOff') office = action === 'screenOn' ? 'on' : 'off';
          if (action === 'remove') window.desktopComputers = devices.filter(device => device.deviceId !== deviceId);
        },
      } });
    }, directoryComputers);
    await page.setViewportSize({ width: remote ? 960 : 1440, height: 900 });
    await page.goto('/e2e/remote-desktop-tabs-harness.html' + (remote ? '?remote' : ''));
    await page.locator('.sidebar-tabs').getByRole('button', { name: '远程桌面', exact: true }).click();
    await checkDirectoryActions(page, info, expect);
    expect(commands).toEqual(['office/screenOff', 'office/screenOn', 'office/revoke', 'home/remove']);
  });
}
