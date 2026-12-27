import { expect, test, type Page } from '@playwright/test';
import type { AndroidApp, AndroidDevice, DisplayRequest } from '../../../shared/android-display/protocol';
import { dashboard, deviceBridge, layouts, relay, type Mode } from './android-display-host';
import { capture, longPress, openPanel, selectors, waitForPopup } from './android-display-checks';

const phone: AndroidDevice = { serial: 'emulator-5554', name: 'Pixel 9', status: 'online', wifi: false };
const user = 0;
const app: AndroidApp = {
  name: '随手记', package: 'org.example.notepad', version: '1.0', audio: false, icon: '', removable: true,
};
const system = { ...app, name: '日历', package: 'com.android.calendar', removable: false };
const file = { name: 'Notes 1.0.apk', mimeType: 'application/vnd.android.package-archive',
  buffer: Buffer.alloc(390_000) };
file.buffer.set([80, 75, 3, 4]);

function fixture() {
  const mode = { legacy: false, reject: false, installed: false, device: phone };
  const mutations: DisplayRequest[] = [];
  let pause: Promise<void> | undefined;
  const pauseSecondChunk = () => {
    let resume!: () => void;
    pause = new Promise<void>(resolve => { resume = resolve; });
    return resume;
  };
  const request = async (input: DisplayRequest) => {
    if (input.action === 'state') return { sessions: [], devices: [mode.device] };
    if (input.action === 'apps') {
      const apps = mode.installed ? [system, app] : [system];
      return { apps, total: apps.length, packageUser: mode.legacy ? undefined : user };
    }
    mutations.push(input);
    switch (input.action) {
      case 'beginInstall': return { upload: 'token' };
      case 'writeInstall':
        if (input.offset) await pause;
        return {};
      case 'cancelInstall': return {};
      case 'finishInstall': mode.installed = true; return {};
      case 'uninstall':
        if (mode.reject) throw new Error('client.androidDisplay.uninstallFailed');
        mode.installed = false;
        return {};
      default: throw new Error('Unexpected action ' + input.action);
    }
  };
  return { mode, request, mutations, pauseSecondChunk };
}

type Shot = ReturnType<typeof capture>;
type Host = ReturnType<typeof fixture>;

async function choose(page: Page, source: typeof file = file) {
  const [picker] = await Promise.all([
    page.waitForEvent('filechooser'), selectors(page).button('导入 APK').click(),
  ]);
  await picker.setFiles(source);
}

async function verifyInstall(page: Page, host: Host, shot: Shot) {
  const dialog = page.getByRole('dialog');
  const { row, button, search } = selectors(page);
  await expect(button('导入 APK')).toBeEnabled({ timeout: 25_000 });
  await search.focus();
  const caret = (el: HTMLElement) => getComputedStyle(el).caretColor;
  expect(await search.evaluate(caret)).not.toBe('rgba(0, 0, 0, 0)');
  expect(await button('导入 APK').evaluate(caret)).toBe('rgba(0, 0, 0, 0)');
  await shot('list');
  await choose(page, { ...file, name: 'wrong.txt' });
  const invalid = page.getByText('请选择有效的 APK 文件。');
  await expect(invalid).toBeVisible();
  expect(await invalid.evaluate(node => parseFloat(getComputedStyle(node).maxWidth))).toBeLessThanOrEqual(400);
  await shot('invalid');
  await expect(dialog).toHaveCount(0);
  await choose(page);
  await expect(dialog).toContainText(file.name);
  await expect(invalid).toHaveCount(0);
  await expect(dialog).toContainText(phone.serial);
  await dialog.getByRole('button', { name: /取\s*消/ }).click();
  await expect(dialog).toHaveCount(0);
  expect(host.mutations).toEqual([]);
  await choose(page);
  await waitForPopup(dialog.locator('.ant-modal-content'));
  await shot('install');
  await dialog.getByRole('button', { name: '确认安装' }).click();
  await expect(row(app.package)).toBeVisible({ timeout: 20_000 });
  await expect(dialog).toHaveCount(0);
  expect(host.mutations[0]).toEqual({ action: 'beginInstall', serial: phone.serial, user, size: file.buffer.length });
  const chunks = host.mutations.flatMap(item => item.action === 'writeInstall' ? [item] : []);
  expect(chunks.map(item => item.offset)).toEqual([0, 192 * 1024]);
  expect(Buffer.concat(chunks.map(item => Buffer.from(item.data, 'base64'))).equals(file.buffer)).toBe(true);
  expect(host.mutations.at(-1)).toEqual({ action: 'finishInstall', upload: 'token' });
}

async function verifyUninstall(page: Page, host: Host, shot: Shot) {
  const { row } = selectors(page);
  const remove = page.getByRole('menuitem', { name: '卸载应用' });
  const dialog = page.getByRole('dialog');
  await row(system.package).click({ button: 'right' });
  await expect(remove).toHaveAttribute('aria-disabled', 'true');
  await waitForPopup(page.getByRole('menu').last());
  await shot('system');
  await page.keyboard.press('Escape');
  const target = row(app.package).getByRole('button').first();
  await target.click({ button: 'right' });
  await waitForPopup(page.getByRole('menu').last());
  const items = await page.getByRole('menuitem').allTextContents();
  await shot('menu');
  await page.keyboard.press('Escape');
  await expect(remove).toHaveCount(0);
  await longPress(page, target, '卸载应用');
  expect(await page.getByRole('menuitem').allTextContents()).toEqual(items);
  await remove.click();
  await expect(dialog).toContainText(app.name);
  await expect(dialog).toContainText(app.package);
  await expect(dialog).toContainText(phone.serial);
  await waitForPopup(dialog.locator('.ant-modal-content'));
  await shot('uninstall');
  await dialog.getByRole('button', { name: /取\s*消/ }).click();
  await expect(dialog).toHaveCount(0);
  expect(host.mutations.some(item => item.action === 'uninstall')).toBe(false);
  await row(app.package).hover();
  await row(app.package).getByRole('button', { name: /更多操作/ }).click();
  expect(await page.getByRole('menuitem').allTextContents()).toEqual(items);
  await remove.click();
  await dialog.getByRole('button', { name: '确认卸载' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(row(app.package)).toHaveCount(0);
  await expect(row(system.package)).toBeVisible();
  expect(host.mutations.filter(item => item.action === 'uninstall'))
    .toEqual([{ action: 'uninstall', serial: phone.serial, user, package: app.package }]);
}

async function pinAndroid(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem('codex-switch:discovery-sidebar-tools', JSON.stringify(['android-display']));
    localStorage.setItem('codex-switch.web.discovery-sidebar-tools', JSON.stringify(['android-display']));
  });
}

async function openPinned(page: Page, mode: Mode) {
  const { panel, button } = selectors(page);
  const icon = page.locator('.app-sidebar, .desktop-sidebar').locator('svg.lucide-android-menu');
  await expect(icon).toBeVisible({ timeout: 20_000 });
  await icon.click();
  await expect(panel).toBeVisible();
  if (mode === 'local' || (await button('选择电脑').innerText()).includes('Office PC')) return;
  await button('选择电脑').click();
  await page.getByRole('menuitemradio', { name: 'Office PC 在线' }).click({ timeout: 10_000 });
  await expect(button('选择电脑')).toContainText('Office PC');
}

for (const mode of ['local', 'remote', 'web'] as Mode[]) for (const layout of layouts) {
  const prefix = 'packages-' + mode + '-' + layout.suffix;
  test(prefix + ' import and remove from the selected phone', async ({ page, context }) => {
    const server = await relay(context);
    const host = fixture();
    const shot = capture(page, prefix);
    try {
      await pinAndroid(page);
      await dashboard(page, host, server.endpoint, { mode, ...layout });
      await openPinned(page, mode);
      await verifyInstall(page, host, shot);
      await verifyUninstall(page, host, shot);
    } finally {
      await page.close();
      await server.close();
    }
  });
}

const emulatorApk = process.env.REMOTEAI_ANDROID_APK_FIXTURE;
for (const mode of ['local', 'remote', 'web'] as Mode[]) {
  test(mode + ' emulator APK installation and removal', async ({ page, context }) => {
    test.skip(!emulatorApk || !/^emulator-\d+$/.test(process.env.REMOTEAI_ANDROID_EMULATOR ?? ''),
      'Use the opt-in package test script with an isolated emulator');
    const server = await relay(context);
    const host = deviceBridge();
    const shot = capture(page, 'apk-' + mode);
    const { button, list, row, search } = selectors(page);
    const dialog = page.getByRole('dialog');
    const id = 'ai.remote.display.test.notes';
    try {
      await pinAndroid(page);
      await dashboard(page, host, server.endpoint, { mode, dark: mode === 'remote', large: mode === 'remote' });
      if (mode !== 'web') await page.locator('.sidebar-collapse-button[aria-expanded=true]').first().click();
      await openPinned(page, mode);
      await expect(button('导入 APK')).toBeEnabled({ timeout: 30_000 });
      await expect(list.getByRole('listitem').first()).toBeVisible();
      await search.focus();
      await shot('list');
      const [picker] = await Promise.all([page.waitForEvent('filechooser'), button('导入 APK').click()]);
      await picker.setFiles(emulatorApk!);
      await waitForPopup(dialog.locator('.ant-modal-content'));
      await shot('install');
      await dialog.getByRole('button', { name: '确认安装' }).click();
      await expect(dialog).toHaveCount(0, { timeout: 40_000 });
      await search.fill(id);
      await expect(row(id)).toBeVisible({ timeout: 40_000 });
      await expect(row(id).locator('img')).toBeVisible();
      await shot('installed');
      await search.clear();
      await row(id).click({ button: 'right' });
      await waitForPopup(page.getByRole('menu').last());
      await shot('menu');
      await page.getByRole('menuitem', { name: '卸载应用' }).click();
      await waitForPopup(dialog.locator('.ant-modal-content'));
      await shot('uninstall');
      await dialog.getByRole('button', { name: '确认卸载' }).click();
      await expect(dialog).toHaveCount(0, { timeout: 30_000 });
      await expect(list).toHaveAttribute('aria-busy', 'false', { timeout: 40_000 });
      await search.fill(id);
      await expect(list).toContainText('未找到匹配的应用');
      await shot('removed');
      expect(host.calls.filter(call => call.action === 'finishInstall')).toHaveLength(1);
      expect(host.calls.filter(call => call.action === 'uninstall')).toHaveLength(1);
    } catch (error) {
      host.report();
      if (!page.isClosed()) await shot('failure');
      throw error;
    } finally {
      await page.close();
      await server.close();
      await host.close();
    }
  });
}

test('cancelling a remote transfer discards the upload without starting installation', async ({ page, context }) => {
  const server = await relay(context);
  const host = fixture();
  const resume = host.pauseSecondChunk();
  const dialog = page.getByRole('dialog');
  const shot = capture(page, 'packages-remote-light');
  try {
    await dashboard(page, host, server.endpoint, { mode: 'remote', dark: false, large: false });
    await openPanel(page, 'remote');
    await choose(page);
    await dialog.getByRole('button', { name: '确认安装' }).click();
    await expect(dialog.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '50');
    await expect.poll(() => host.mutations.length).toBe(3);
    await shot('transfer');
    await dialog.getByRole('button', { name: /取\s*消/ }).click();
    await expect(dialog).toHaveCount(0);
    await expect.poll(() => host.mutations.map(item => item.action)).toEqual([
      'beginInstall', 'writeInstall', 'writeInstall', 'cancelInstall',
    ]);
    resume();
    await expect(selectors(page).row(app.package)).toHaveCount(0);
  } finally {
    resume();
    await page.close();
    await server.close();
  }
});

test('older hosts, rejected uninstalls and changing devices preserve the catalog', async ({ page, context }) => {
  const server = await relay(context);
  const host = fixture();
  const { button, row } = selectors(page);
  const dialog = page.getByRole('dialog');
  try {
    host.mode.legacy = true;
    host.mode.installed = true;
    await dashboard(page, host, server.endpoint, { mode: 'local', dark: false, large: false });
    await openPanel(page, 'local');
    await expect(row(app.package)).toBeVisible();
    await expect(button('导入 APK')).toBeDisabled();
    host.mode.legacy = false;
    await button('刷新设备和应用').click();
    await expect(button('导入 APK')).toBeEnabled();
    await row(app.package).click({ button: 'right' });
    await page.getByRole('menuitem', { name: '卸载应用' }).click();
    host.mode.reject = true;
    await dialog.getByRole('button', { name: '确认卸载' }).click();
    await expect(dialog.getByRole('alert')).toContainText('卸载失败');
    await expect(row(app.package)).toBeVisible();
    await capture(page, 'packages-local-light')('rejected');
    await dialog.getByRole('button', { name: /取\s*消/ }).click();
    await choose(page);
    await expect(dialog.getByRole('button', { name: '确认安装' })).toBeEnabled();
    host.mode.device = { ...phone, serial: 'different' };
    await expect(dialog.getByRole('button', { name: '确认安装' })).toBeDisabled({ timeout: 9_000 });
    expect(host.mutations).toHaveLength(1);
  } finally {
    await page.close();
    await server.close();
  }
});
