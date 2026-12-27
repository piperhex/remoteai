// Explicitly selected Windows test only. Use real scan codes, never paste or inject Unicode over CDP.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { expect as baseExpect } from '@playwright/test';
import { clientMessages } from '../../../scripts/i18n-fixture.mjs';

const expect = baseExpect.configure({ timeout: 15_000 });
const keys = fileURLToPath(new URL('./android-pinyin-keys.ps1', import.meta.url));
const messages = clientMessages();

async function checkSettings(page, shot) {
  const dialog = page.getByRole('dialog');
  for (const payload of ['en', 'ja', 'ru', 'zh']) {
    await page.evaluate(payload => window.__TAURI_INTERNALS__.invoke('plugin:event|emit',
      { event: 'codex-switch:language-changed', payload }), payload);
    const copy = clientMessages(payload);
    const button = page.getByRole('button', { name: copy['client.androidDisplay.usingPhoneInput'] });
    await button.click();
    const toggle = dialog.getByRole('switch', { name: copy['client.androidDisplay.computerInput'] });
    await expect(toggle).toHaveAttribute('aria-checked', 'false');
    await toggle.click();
    await expect(dialog).toContainText(copy['client.androidDisplay.inputRestartHint']);
    await expect(dialog).toContainText(copy['client.androidDisplay.computerInputHint']);
    await page.mouse.move(0, 0);
    await page.waitForTimeout(350);
    await expect(page.locator('.toast, .ant-message-notice')).toHaveCount(0);
    expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await shot(payload === 'zh' ? 'settings' : 'settings-' + payload);
    if (payload !== 'zh') {
      await dialog.locator('.ant-modal-close').click();
      await expect(dialog).toHaveCount(0);
    }
  }
  await dialog.getByRole('button', { name: messages['client.androidDisplay.applyRestart'] }).click();
}

// Clock and Phone only show the clear button after receiving text. Sample its decoded pixels
// without requesting the contents of an Android field.
function hasQuery(screen) {
  return screen.evaluate(node => {
    const { width, height } = node;
    const ctx = node.getContext('2d');
    const { data } = ctx.getImageData(.9 * width, .03 * height, .055 * width, .045 * height);
    let ink = 0;
    for (let i = 1; i < data.length; i += 4) {
      if (Math.abs(data[i] - data[1]) > 90) ink++;
    }
    return ink > 24;
  });
}

async function checkKeys(page, pid, point, { screen, shot }) {
  const input = page.locator('textarea[data-computer=true]');
  const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-File', keys,
    '-TestProcessId', String(pid), '-X', String(point.x), '-Y', String(point.y)],
  { windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'] });
  const exit = once(child, 'exit');
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const timeout = setTimeout(() => child.kill(), 30_000);
  const next = async value => expect((await lines.next()).value).toBe(value);
  try {
    await next('focused');
    await expect(input).toBeFocused();
    await input.evaluate(el => {
      el.addEventListener('compositionend', event => {
        // Retain only the pass/fail signal for this known test word.
        el.dataset.confirmed = event.data === '北京' && !el.dataset.confirmed ? 'once' : 'unexpected';
      });
    });
    child.stdin.write('compose\n');
    await next('typed');
    await expect(input).toHaveAttribute('data-composing', 'true');
    await expect(input).toHaveValue(/^bei'?jing$/);
    expect(await hasQuery(screen)).toBe(false);
    await shot('composing');
    child.stdin.write('choose\n');
    await next('chosen');
    await expect(input).toHaveAttribute('data-confirmed', 'once');
    await expect(input).toHaveValue('');
  } finally {
    child.stdin.end();
    const [code] = await exit;
    clearTimeout(timeout);
    expect(code).toBe(0);
  }
}

export async function testPinyin(page, { state, pid, output, app }) {
  const serial = process.env.REMOTEAI_ANDROID_SERIAL;
  const dialer = /^emulator-\d+$/.test(serial) && app === 'com.google.android.dialer';
  if (!dialer) expect(app).toBe('com.google.android.deskclock');
  const shot = name => page.screenshot({ path: join(output, (dialer ? 'dialer-' : 'windows-') + name + '.png'),
    animations: 'disabled', caret: 'initial' });
  const view = page.getByRole('region', { name: 'Android 副屏', exact: true });
  const find = view.getByRole('textbox', { name: '搜索应用' });
  await find.fill(app);
  await view.locator('[data-package="' + app + '"]').getByRole('button').first().click();
  await find.clear();
  const screen = view.locator('canvas[data-ready=true]');
  await expect(screen).toBeVisible();
  await page.waitForTimeout(1200);
  await checkSettings(page, shot);
  await expect.poll(async () => (await state(page)).sessions[0]?.config.computerInput).toBe(true);
  await expect(view.getByRole('button', { name: messages['client.androidDisplay.usingComputerInput'] })).toBeEnabled();
  await expect(screen).toBeVisible();
  await page.waitForTimeout(dialer ? 3900 : 1500);
  const { sessions } = await state(page);
  expect(sessions).toHaveLength(1);
  expect(sessions[0]).toMatchObject({ serial, app: { package: app }, config: { computerInput: true } });
  const box = await screen.boundingBox();
  if (!dialer) {
    // Search for a city in World Clock. Leave the list without adding a city.
    await screen.click({ position: { x: box.width * .854, y: box.height * .811 } });
    await page.waitForTimeout(1100);
  }
  const point = { x: Math.round(box.x + .36 * box.width), y: Math.round(box.y + .05 * box.height) };
  await page.mouse.click(point.x, point.y);
  await page.mouse.move(0, 0);
  await page.waitForTimeout(dialer ? 1300 : 450);
  expect(await hasQuery(screen)).toBe(false);
  await shot('ready');
  await checkKeys(page, pid, point, { screen, shot });
  await expect.poll(() => hasQuery(screen)).toBe(true);
  await page.waitForTimeout(350);
  await expect(view.getByText(messages['client.androidDisplay.inputUnavailable'])).toHaveCount(0);
  await expect(screen).toBeVisible();
  await shot('result');
  console.log('Microsoft Pinyin committed 北京 once. Inspect the Android search field in',
    dialer ? 'dialer-result.png' : 'windows-result.png');
}
