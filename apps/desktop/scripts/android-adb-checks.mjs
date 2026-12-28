import { once } from 'node:events';
import { readdir } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { expect as baseExpect } from '@playwright/test';

const expect = baseExpect.configure({ timeout: 25_000 });

/** A real ADB client sees an empty device list. Never contact the user's ADB daemon or USB devices. */
async function emptyDevices() {
  const requests = [];
  const server = createServer(socket => {
    let data = '';
    socket.setTimeout(5000, () => socket.destroy());
    socket.on('data', chunk => {
      data += chunk.toString('ascii');
      if (data.length < 4 || data.length < parseInt(data.slice(0, 4), 16) + 4) return;
      const service = data.slice(4);
      requests.push(service);
      if (service === 'host:version') socket.end('OKAY00040029');
      else if (service === 'host:devices-l') socket.end('OKAY0000');
      else socket.destroy();
    });
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  return { requests, address: 'tcp:127.0.0.1:' + server.address().port, close: () => server.close() };
}

async function open(page) {
  await page.evaluate(() => {
    localStorage.setItem('codex-switch:language', 'zh');
    localStorage.setItem('codex-switch:theme-mode', 'light');
  });
  await page.goto(new URL('/', page.url()).href, { waitUntil: 'domcontentloaded' });
  await page.locator('.app-sidebar').getByRole('button', { name: '发现', exact: true }).click();
  await page.getByRole('button', { name: 'Android 副屏', exact: true }).click();
  await expect(page.locator('.toast, .ant-message-notice')).toHaveCount(0);
}

export async function isolatedAdbHost(profile) {
  const devices = await emptyDevices();
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^(path|android_.*|adb_.*|home|localappdata)$/i.test(key)) delete env[key];
  }
  // Exercise Windows profiles containing spaces and non-ASCII user names.
  const local = join(profile, 'Test 用户', 'Local');
  Object.assign(env, { LOCALAPPDATA: local, HOME: profile, ADB_SERVER_SOCKET: devices.address,
    PATH: [env.SystemRoot, join(env.SystemRoot, 'System32')].join(';') });
  const verify = async (page, output, state) => {
    const shot = name => page.screenshot({
      path: join(output, name + '.png'), animations: 'disabled', caret: 'initial',
    });
    expect(await state(page)).toMatchObject({
      deviceError: 'client.androidDisplay.adbMissing', adbInstall: 'available',
    });
    await open(page);
    const setup = page.getByRole('button', { name: '一键安装 ADB', exact: true });
    await expect(setup).toBeEnabled();
    await shot('missing');
    await setup.click();
    await expect(page.getByRole('button', { name: /正在(下载|安装) ADB/ })).toBeDisabled();
    await shot('downloading');
    const add = page.getByRole('button', { name: '添加设备', exact: true });
    await expect(add).toBeVisible({ timeout: 150_000 });
    await expect(setup).toHaveCount(0);
    await shot('installed');
    expect(devices.requests).toContain('host:devices-l');
    expect(devices.requests.every(service => ['host:version', 'host:devices-l'].includes(service))).toBe(true);
    const root = join(local, 'dev.codex.switch', 'android-display');
    const folders = await readdir(root);
    expect(folders).toHaveLength(1);
    expect((await readdir(join(root, folders[0]))).sort()).toEqual(
      ['adb.exe', 'AdbWinApi.dll', 'AdbWinUsbApi.dll', 'NOTICE.txt', 'source.properties'].sort());
    expect(await state(page)).toEqual({ deviceError: null, devices: [], sessions: [] });
    await open(page);
    await expect(add).toBeVisible();
    await expect(setup).toHaveCount(0);
    console.log('WebView2 installed ADB in the isolated profile, refreshed the empty device list and reused it.');
  };
  return { env, verify, close: devices.close };
}
