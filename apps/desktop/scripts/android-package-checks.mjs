// The package test driver builds a fresh launcher APK and refuses to run against physical phones.
import { join } from 'node:path';
import { expect as baseExpect } from '@playwright/test';
import { clientMessages } from '../../../scripts/i18n-fixture.mjs';

const expect = baseExpect.configure({ timeout: 40_000 });
const packageName = 'ai.remote.display.test.notes';

async function verifyLanguages(page, dialog) {
  for (const payload of ['en', 'ja', 'ru', 'zh']) {
    const messages = clientMessages(payload);
    await page.evaluate(payload => window.__TAURI_INTERNALS__.invoke('plugin:event|emit',
      { event: 'codex-switch:language-changed', payload }), payload);
    await expect(dialog).toContainText(messages['client.androidDisplay.installHint']);
    await expect(page.getByRole('button', { name: messages['client.androidDisplay.importApk'] })).toBeEnabled();
    expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  }
}

async function install(page, { apk, serial, capture }) {
  const button = page.getByRole('button', { name: '导入 APK' });
  await expect(button).toBeEnabled();
  const [picker] = await Promise.all([page.waitForEvent('filechooser'), button.click()]);
  await picker.setFiles(apk);
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('Daily Notes.apk');
  await expect(dialog).toContainText(serial);
  if (capture) {
    await verifyLanguages(page, dialog);
    await capture('install');
  }
  await dialog.getByRole('button', { name: '确认安装' }).click();
  await expect(dialog).toHaveCount(0);
}

export async function verifyPackages(page, { serial, apk, output, state }) {
  const capture = async name => {
    await expect(page.locator('.toast, .ant-message-notice')).toHaveCount(0);
    await page.screenshot({ path: join(output, 'apk-' + name + '.png'), animations: 'disabled', caret: 'initial' });
  };
  await page.locator('.app-sidebar svg.lucide-android-menu').click();
  const panel = page.getByRole('region', { name: 'Android 副屏', exact: true });
  const device = panel.getByRole('button', { name: '选择 Android 设备' });
  const row = panel.locator('[data-package="' + packageName + '"]');
  await expect(device).toHaveAttribute('title', serial);
  await expect(panel.getByRole('button', { name: '导入 APK' })).toBeEnabled();
  await expect(row).toHaveCount(0);
  await capture('list');
  await install(page, { apk, serial, capture });
  await expect(row).toBeVisible();
  // Picking the very same file again should update the existing app, with only one launcher row.
  await install(page, { apk, serial });
  await expect(panel.getByRole('list')).toHaveAttribute('aria-busy', 'false');
  await expect(row).toHaveCount(1);
  await row.getByRole('button').first().click();
  await expect(panel.getByRole('tab')).toHaveCount(1);
  await expect(panel.locator('canvas[data-ready=true]')).toBeVisible();
  const [session] = (await state(page)).sessions;
  expect(session.connected).toBe(true);
  expect(session.serial).toBe(serial);
  expect(session.app.package).toBe(packageName);
  await capture('running');
  await row.click({ button: 'right' });
  await page.getByRole('menuitem', { name: '卸载应用' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText(packageName);
  await expect(dialog).toContainText(serial);
  await capture('uninstall');
  await dialog.getByRole('button', { name: '确认卸载' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(panel.getByRole('list')).toHaveAttribute('aria-busy', 'false');
  await expect(row).toHaveCount(0);
  await expect(panel.getByRole('tab')).toHaveCount(0);
  expect((await state(page)).sessions).toEqual([]);
  await capture('removed');
  console.log('Verified WebView2 language switching, APK installation, update, launch and removal of the running app.');
}
