// Windows production bundle and WebView2 smoke test. Start with just the configured main window.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, readdir, rm, rmdir, unlink } from 'node:fs/promises';
import { createServer } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, expect as baseExpect } from '@playwright/test';
import { preview } from 'vite';
import { clientMessages } from '../../../scripts/i18n-fixture.mjs';
import { testBrowserArguments } from '../../../scripts/test-browser.mjs';
import { checkEndAll, checkSecondDevice, checkWindows, detachByMenu } from './android-window-checks.mjs';
import { observeServers, verifyShutdown } from './android-server-checks.mjs';
import { rendererChecks } from './android-renderer-checks.mjs';
import { isolatedAdbHost } from './android-adb-checks.mjs';

const expect = baseExpect.configure({ timeout: 25_000 });
const checkAdb = process.argv[3] === '--install-adb';
const launcher = process.argv[3] === '--launcher';
const serial = process.env.REMOTEAI_ANDROID_SERIAL;
const apps = [process.env.REMOTEAI_ANDROID_FIRST, process.env.REMOTEAI_ANDROID_SECOND];
const emulator = /^emulator-\d+$/.test(serial ?? '');
const secondDevice = process.env.REMOTEAI_ANDROID_SECOND_DEVICE;
if (secondDevice && (!/^emulator-\d+$/.test(secondDevice) || secondDevice === serial)) {
  throw Error('The second test device must be a separate emulator.');
}
const hasPhone = !!serial && apps.every(app => /^[\w.]+$/.test(app ?? ''));
if (process.platform !== 'win32' || !process.argv[2] || (!checkAdb && !hasPhone)) {
  throw Error('Pass the Windows codex_switch_lib_tests executable and either --install-adb or phone targets.');
}
const desktop = fileURLToPath(new URL('../', import.meta.url));
const checkIme = process.env.REMOTEAI_ANDROID_PINYIN === '1';
if (checkIme && process.env.REMOTEAI_ANDROID_APK_FIXTURE) throw Error('Select only one native test mode.');
const output = checkAdb ? resolve(desktop, '../../.artifacts/android-adb/webview2')
  : checkIme ? resolve(desktop, '../../.artifacts/android-ime')
  : resolve(desktop, '../../.artifacts/android-tabs/webview2', emulator ? 'emulator' : '.');
const id = randomUUID();
const profile = join(output, id);
await mkdir(output, { recursive: true });

async function availablePort() {
  const socket = createServer().listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const { port } = socket.address();
  socket.close();
  await once(socket, 'close');
  return port;
}

function state(page) {
  return page.evaluate(() => window.__TAURI_INTERNALS__.invoke('android_display', { request: { action: 'state' } }));
}

async function checkLongOrientationLabel(page, messages) {
  const fontSize = size => page.evaluate(size => {
    localStorage.setItem('codex-switch:global-font-size', String(size));
    window.dispatchEvent(new Event('codex-switch:gui-appearance-changed'));
  }, size);
  const button = (scope, key) => scope.getByRole('button', { name: messages[key], exact: true });
  const dialog = page.getByRole('dialog');
  await fontSize(24);
  try {
    await expect.poll(() => page.evaluate(() =>
      Number(document.documentElement.style.getPropertyValue('--app-font-scale')))).toBeCloseTo(24 / 14);
    await button(page, 'client.androidDisplay.more').click();
    await page.getByRole('menuitem', { name: messages['client.androidDisplay.settings'] }).click();
    await button(dialog, 'client.mobile.switchToPortrait').click();
    const rotate = button(dialog, 'client.mobile.switchToLandscape');
    await expect(rotate).toBeVisible();
    const app = dialog.locator('strong');
    expect(await app.evaluate(el => el.clientWidth > 0 && el.scrollWidth <= el.clientWidth)).toBe(true);
    expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await page.mouse.move(0, 0);
    await capture(page, 'orientation-large');
    await button(dialog, 'client.androidDisplay.cancel').click();
    await expect(dialog).toHaveCount(0);
    await expect(button(page, 'client.mobile.switchToPortrait')).toBeEnabled();
  } finally { await fontSize(14); }
}

async function languages(page) {
  // Exercise the same native event as the settings page. The fixture has no account or translation server.
  const headings = new Set();
  for (const payload of ['en', 'ja', 'ru', 'zh']) {
    await page.evaluate(payload => window.__TAURI_INTERNALS__.invoke('plugin:event|emit',
      { event: 'codex-switch:language-changed', payload }), payload);
    await expect.poll(() => page.evaluate(() => document.documentElement.lang.split('-')[0])).toBe(payload);
    const title = page.locator('section[aria-label] > aside h1');
    await expect(title).toBeVisible();
    await expect(title).not.toContainText('client.');
    headings.add(await title.textContent());
    await expect(page.locator('canvas[data-ready=true]')).toBeVisible();
    const messages = clientMessages(payload);
    await expect(page.getByRole('button', { name: messages['client.mobile.switchToPortrait'] })).toBeEnabled();
    if (payload !== 'zh') await capture(page, payload);
    if (payload === 'ru') await checkLongOrientationLabel(page, messages);
  }
  expect(headings.size).toBe(4);
}

async function capture(page, name) {
  // The isolated test host omits the file-open and deep-link queues. Let their startup notices expire.
  await expect(page.locator('.toast, .ant-message-notice')).toHaveCount(0);
  const list = page.locator('section[aria-label] > aside [role=list]');
  await expect.poll(() => list.evaluate(el => {
    const width = getComputedStyle(el, '::-webkit-scrollbar').width;
    const buttons = getComputedStyle(el, '::-webkit-scrollbar-button').display;
    const color = getComputedStyle(el).scrollbarColor;
    const track = el.offsetWidth - el.clientWidth;
    return { width, buttons, color, track, overflow: el.scrollHeight > el.clientHeight };
  })).toEqual({ width: '8px', buttons: 'none', color: 'auto', track: 8, overflow: true });
  await page.screenshot({ path: join(output, name + '.png'), animations: 'disabled', caret: 'initial' });
}

async function launchApps(panel, page) {
  const tabs = panel.getByRole('tab');
  const canvas = panel.locator('canvas[data-ready=true]');
  const search = panel.getByRole('textbox', { name: '搜索应用' });
  for (const [index, app] of apps.entries()) {
    await search.fill(app);
    await expect.poll(() => panel.getByRole('list').evaluate(el => el.offsetWidth - el.clientWidth)).toBe(0);
    await panel.locator('[data-package="' + app + '"]').getByRole('button').first().click();
    await search.clear();
    await expect(tabs).toHaveCount(index + 1);
    await expect(tabs.last()).toHaveAttribute('aria-selected', 'true');
    await expect(canvas).toBeVisible();
    await expect.poll(() => canvas.evaluate(node => {
      const context = node.getContext('2d');
      const colors = new Set();
      for (let y = 1; y < 20; y++) for (let x = 1; x < 20; x++) {
        colors.add(context.getImageData(x * node.width / 20, y * node.height / 20, 1, 1).data[0]);
      }
      return colors.size;
    })).toBeGreaterThan(3);
    if (!index && app === 'com.google.android.calculator') {
      await canvas.press('7');
      await canvas.press('3');
    }
    // The emulator can decode the Android launch animation well before the app has finished starting.
    await page.waitForTimeout(emulator ? 2_500 : 600);
    await capture(page, index ? 'two' : 'portrait');
  }
}

function launcherControls() {
  const button = (page, name) => page.getByRole('button', { name, exact: true });
  const tabs = page => page.getByRole('tab');
  const canvas = page => page.locator('canvas[data-ready=true]');
  const shot = (page, name) => page.screenshot({ path: join(output, name + '.png'),
    animations: 'disabled', caret: 'initial' });
  const show = async page => {
    await button(page, '打开应用').click();
    const picker = page.getByRole('dialog', { name: '打开应用' });
    await expect(picker.getByRole('textbox', { name: '搜索应用' })).toBeFocused();
    for (const label of ['全部', '收藏', '最近']) await expect(button(picker, label)).toBeVisible();
    await expect(button(picker, '运行中')).toHaveCount(0);
    return picker;
  };
  const open = async (page, app, name) => {
    const picker = await show(page);
    await picker.getByRole('textbox', { name: '搜索应用' }).fill(app);
    const launch = picker.locator('[data-package="' + app + '"]').getByRole('button');
    await expect(launch).toBeVisible();
    await shot(page, name);
    await launch.click();
    await expect(picker).toBeHidden();
    await expect(canvas(page)).toBeVisible();
    await page.waitForTimeout(emulator ? 2_500 : 600);
  };
  const recent = async (page, app, name) => {
    const picker = await show(page);
    await button(picker, '最近').click();
    await expect(picker.getByRole('listitem').first()).toHaveAttribute('data-package', app);
    await shot(page, name);
    return picker;
  };
  return { open, recent, shot, tabs, canvas };
}

async function checkLauncher(main) {
  const { open, recent, shot, tabs, canvas } = launcherControls();
  await main.getByRole('textbox', { name: '搜索应用' }).fill(apps[0]);
  await expect(main.locator('[data-package="' + apps[0] + '"]')).toBeVisible();
  await expect(main.locator('.toast, .ant-message-notice')).toHaveCount(0);
  await open(main, apps[0], 'launcher-main');
  const previous = await recent(main, apps[0], 'launcher-active');
  await main.keyboard.press('Escape');
  await expect(previous).toBeHidden();
  const child = await detachByMenu(main, 0);
  await expect(tabs(main)).toHaveCount(0);
  await open(child, apps[1], 'launcher-detached');
  await expect(tabs(child)).toHaveCount(2);
  await expect(tabs(child).last()).toHaveAttribute('aria-selected', 'true');
  await expect(tabs(main)).toHaveCount(0);
  await expect(canvas(child)).toBeVisible();
  const dialog = await recent(child, apps[1], 'launcher-recent');
  await dialog.locator('[data-package="' + apps[0] + '"]').getByRole('button').click();
  await expect(tabs(child).first()).toHaveAttribute('aria-selected', 'true');
  await expect(canvas(child)).toBeVisible();
  await shot(child, 'launcher-switched');
}

async function verify(page, measurements) {
  // Verify the actual IPC endpoint before the app loads and automatically queries a phone's catalog.
  const initial = await state(page);
  const online = initial.devices.filter(d => d.status === 'online').map(d => d.serial);
  if (secondDevice) expect(online.sort()).toEqual([serial, secondDevice].sort());
  else if (emulator || checkIme || launcher) expect(online).toContain(serial);
  else expect(online).toEqual([serial]);
  expect(initial.sessions).toEqual([]);
  const apk = process.env.REMOTEAI_ANDROID_APK_FIXTURE;
  if (apk && (!emulator || process.env.REMOTEAI_ANDROID_EMULATOR !== serial)) {
    throw Error('Package checks require an isolated emulator.');
  }
  await page.evaluate(({ serial, pin, mode }) => {
    localStorage.setItem('codex-switch:language', 'zh');
    localStorage.setItem('codex-switch:theme-mode', mode);
    if (pin) localStorage.setItem('codex-switch:discovery-sidebar-tools', JSON.stringify(['android-display']));
    // Select the local test target before the first poll, even when a physical phone is also attached.
    localStorage.setItem('remoteai.android-display.[null,null,null]/device', serial);
  }, { serial, pin: !!apk, mode: launcher ? 'dark' : 'light' });
  await page.goto(new URL('/', page.url()).href, { waitUntil: 'domcontentloaded' });
  const button = name => page.getByRole('button', { name, exact: true });
  if (apk) {
    const { verifyPackages } = await import('./android-package-checks.mjs');
    return verifyPackages(page, { serial, apk, output, state });
  }
  const entry = button('连接手机');
  await page.locator('.app-sidebar').getByRole('button', { name: '发现', exact: true }).click();
  await entry.click();
  const panel = page.getByRole('region', { name: 'Android 副屏', exact: true });
  const tabs = panel.getByRole('tab');
  const canvas = panel.locator('canvas[data-ready=true]');
  await expect(button('选择 Android 设备')).toHaveAttribute('title', serial);
  if (launcher) {
    await checkLauncher(page);
    const { sessions } = await state(page);
    expect(sessions.map(tab => tab.app.package)).toEqual(apps);
    expect(sessions.every(tab => tab.serial === serial && tab.connected)).toBe(true);
    return;
  }
  if (process.argv[3] === '--resize') {
    const { verifyResolution } = await import('./android-resize-checks.mjs');
    return verifyResolution(page, { serial, app: apps[0], state, output });
  }
  if (checkIme) {
    const { testPinyin } = await import('./android-pinyin-checks.mjs');
    return testPinyin(page, { state, pid: child.pid, output, app: apps[0] });
  }
  await launchApps(panel, page);
  const running = (await state(page)).sessions;
  expect(new Set(running.map(tab => tab.displayId)).size).toBe(2);
  expect(running.every(tab => tab.serial === serial && tab.connected)).toBe(true);
  await tabs.first().click();
  await expect(canvas).toBeVisible();
  await button('切换横屏').click();
  await expect.poll(() => canvas.evaluate(node => node.width > node.height)).toBe(true);
  await expect(button('切换竖屏')).toBeEnabled();
  await button('返回发现').click();
  await expect(panel).toHaveCount(0);
  await entry.click();
  await expect(tabs).toHaveCount(2);
  await expect(tabs.first()).toHaveAttribute('aria-selected', 'true');
  await expect(canvas).toBeVisible();
  await expect.poll(() => canvas.evaluate(node => node.width > node.height)).toBe(true);
  const resumed = (await state(page)).sessions;
  expect(resumed.map(tab => tab.id)).toEqual(running.map(tab => tab.id));
  expect(page.context().pages()).toHaveLength(1);
  await capture(page, 'resumed');
  await page.evaluate(() => window.__TAURI_INTERNALS__.invoke('park_browser_tab'));
  await expect.poll(() => page.context().pages().length).toBe(2);
  const sameServers = await observeServers(serial);
  await checkWindows(page, output, id, measurements);
  expect((await state(page)).sessions).toEqual(resumed);
  if (secondDevice) {
    await checkSecondDevice(page, output, { serial: secondDevice, app: apps[1] }, state);
    expect((await state(page)).sessions).toEqual(resumed);
    await verifyShutdown(secondDevice);
  }
  await sameServers();
  await languages(page);
  await page.evaluate(() => {
    localStorage.setItem('codex-switch:theme-mode', 'dark');
    localStorage.setItem('codex-switch:global-font-size', '18');
  });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.locator('.app-sidebar').getByRole('button', { name: '发现', exact: true }).click();
  await entry.click();
  await expect(tabs.first()).toHaveAttribute('aria-selected', 'true');
  await expect(canvas).toBeVisible();
  expect((await state(page)).sessions.map(tab => tab.id)).toEqual(running.map(tab => tab.id));
  await capture(page, 'reload');
  console.log('WebView2 resumed both native sessions. Display IDs:', running.map(tab => tab.displayId));
  if (process.env.REMOTEAI_ANDROID_CLOSE_SESSIONS === '1') {
    await checkEndAll(page, output);
    expect((await state(page)).sessions).toEqual([]);
    console.log('Confirmed native close ended only the two selected test sessions.');
  }
}

const port = await availablePort();
const server = await preview({ configFile: false, root: desktop, build: { outDir: join(desktop, 'dist') },
  preview: { host: '127.0.0.1', port, strictPort: true },
  plugins: [{ name: 'display-startup', configurePreviewServer(vite) {
    vite.middlewares.use('/display-test.html', (_req, res) => {
      res.setHeader('Content-Type', 'text/html');
      res.end('<!doctype html><title>Remote AI</title>');
    });
  } }],
});
const debug = await availablePort();
const origin = 'http://127.0.0.1:' + debug;
const adbHost = checkAdb ? await isolatedAdbHost(profile) : undefined;
const caret = launcher ? ['--enable-caret-browsing', '--blink-settings=caretBrowsingEnabled=true'] : [];
const child = spawn(resolve(process.argv[2]), ['--ignored', '--nocapture', '--exact',
  'android_display::tests::windows_dashboard'], { windowsHide: true, stdio: ['pipe', 'inherit', 'inherit'],
  env: { ...(adbHost?.env ?? process.env), REMOTEAI_ANDROID_TEST_PORT: String(port), REMOTEAI_ANDROID_TEST_ID: id,
    WEBVIEW2_USER_DATA_FOLDER: profile,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: testBrowserArguments(['--remote-debugging-port=' + debug, ...caret])
      .join(' ') } });
const exited = once(child, 'exit');
let browser, page;
try {
  await expect.poll(async () => {
    try { return (await fetch(origin + '/json/version')).ok; } catch { return false; }
  }).toBe(true);
  browser = await chromium.connectOverCDP(origin);
  await expect.poll(() => {
    page = browser.contexts()[0].pages().find(p => p.url().endsWith('/display-test.html'));
    return Boolean(page);
  }).toBe(true);
  page.setDefaultTimeout(25_000);
  page.on('pageerror', error => console.error(error.message));
  if (adbHost) await adbHost.verify(page, output, state);
  else await verify(page, await rendererChecks(page, child.pid));
} catch (error) {
  if (page && !page.isClosed()) await page.screenshot({ path: join(output, 'failure.png') });
  throw error;
} finally {
  // Default exit keeps both sessions live to exercise the production shutdown worker.
  await browser?.close();
  child.stdin.end();
  const timeout = setTimeout(() => child.kill(), 40_000);
  const [code] = await exited;
  clearTimeout(timeout);
  adbHost?.close();
  await server.close();
  if (dirname(profile) !== output) throw Error('Unexpected WebView2 profile path.');
  await rm(profile, { recursive: true, force: true, maxRetries: 12, retryDelay: 250 });
  // Remove only the test window bounds in this run's per-identifier folder.
  if (process.env.LOCALAPPDATA) {
    const base = resolve(process.env.LOCALAPPDATA);
    const empty = join(base, 'dev.codex.switch.display-test.' + id);
    if (dirname(empty) !== base) throw Error('Unexpected Tauri test directory.');
    const files = await readdir(empty).catch(error => { if (error.code !== 'ENOENT') throw error; return []; });
    for (const name of files) if (/^android-display-\d+\.json$/.test(name)) await unlink(join(empty, name));
    await rmdir(empty).catch(error => { if (error.code !== 'ENOENT') throw error; });
  }
  expect(code).toBe(0);
  if (!checkAdb) await verifyShutdown(serial);
}
