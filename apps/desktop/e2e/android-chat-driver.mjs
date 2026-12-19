import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { prepareHierarchy, hierarchy } from './android-hierarchy.mjs';

const exec = promisify(execFile);
const root = fileURLToPath(new URL('../../../', import.meta.url));
export const output = path.join(root, '.codex-tmp', process.env.ANDROID_CHAT_OUTPUT ?? 'android-chat-regression');
export const apiPort = Number(process.env.CHAT_TEST_API_PORT ?? 1490);
export const apiUrl = `http://127.0.0.1:${apiPort}`;
export const apk = path.resolve(root,
  process.env.ANDROID_CHAT_APK ?? 'apps/native/android/app/build/outputs/apk/release/app-release.apk');
export const serial = process.env.ANDROID_SERIAL ?? 'emulator-5580';
export const applicationId = process.env.ANDROID_CHAT_PACKAGE ?? 'com.codexswitch.mobile';
const isolatedFixture = applicationId === 'com.codexswitch.mobile.regressiontest';
if (!isolatedFixture && (applicationId !== 'com.codexswitch.mobile' || !serial.startsWith('emulator-'))) {
  throw new Error('Physical devices require the separately installed regression fixture.');
}
export const activity = `${applicationId}/com.codexswitch.mobile.MainActivity`;
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function adb(...args) {
  const run = async () => {
    const { stdout } = await exec('adb', ['-s', serial, ...args], {
      encoding: 'utf8', maxBuffer: 4 * 1024 * 1024, timeout: 30_000,
    });
    return stdout.trim();
  };
  try { return await run(); }
  catch (error) {
    // A shared ADB service can restart between hierarchy snapshots. Never replay taps or other mutations.
    if (args[0] !== 'shell' || args[1] !== 'uiautomator'
      || !/daemon|device offline|device.*not found/i.test(String(error))) throw error;
    await pause(1_000);
    return run();
  }
}

export async function serverState() {
  const timeoutMs = Number(process.env.CHAT_TEST_TIMEOUT_MS ?? 5_000);
  const response = await fetch(`${apiUrl}/test/state`, { signal: AbortSignal.timeout(timeoutMs) });
  if (!response.ok) throw new Error(`Local fixture is unavailable: ${response.status}`);
  return response.json();
}

export async function waitFor(check, label, timeout = 35_000) {
  const started = Date.now();
  do {
    if (await check()) return;
    await pause(400);
  } while (Date.now() - started < timeout);
  throw new Error(`Timed out: ${label}`);
}

function decode(value) {
  return value.replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)));
}

export async function nodes() {
  const xml = await hierarchy(adb);
  await writeFile(path.join(output, 'latest-ui.xml'), xml);
  return [...xml.matchAll(/<node\b([^>]*)>/g)].map((match) => {
    const attributes = [...match[1].matchAll(/([\w-]+)="([^"]*)"/g)];
    const node = Object.fromEntries(attributes.map((attr) => [attr[1], decode(attr[2])]));
    node.rect = [...node.bounds.matchAll(/\d+/g)].map((entry) => Number(entry[0]));
    return node;
  });
}

function visible(node) { return node.rect[2] > node.rect[0] && node.rect[3] > node.rect[1]; }
export async function tapNode(node) {
  if (!node || !visible(node)) throw new Error('No visible target');
  const [left, top, right, bottom] = node.rect;
  await adb('shell', 'input', 'tap', String(Math.round((left + right) / 2)), String(Math.round((top + bottom) / 2)));
}

export async function tap(label, options = {}) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const current = await nodes();
    const matches = current.filter((node) =>
      visible(node) && (node.text === label || node['content-desc'] === label));
    const target = options.last ? matches.at(-1) : matches[0];
    if (target) { await tapNode(target); return; }
    if (!options.scroll) break;
    const scroll = current.filter((node) => node.scrollable === 'true' && visible(node)).at(-1);
    if (!scroll) break;
    const [left, top, right, bottom] = scroll.rect;
    const x = String(Math.round((left + right) / 2));
    await adb('shell', 'input', 'swipe', x, String(bottom - 30), x, String(top + 30), '350');
  }
  throw new Error(`Visible control not found: ${label}`);
}

export async function input(target, value) {
  const inputs = (await nodes()).filter((node) => node.class === 'android.widget.EditText');
  const node = typeof target === 'number' ? inputs[target] : inputs.find((entry) => entry['content-desc'] === target);
  await tapNode(node);
  await adb('shell', 'input', 'keycombination', 'KEYCODE_CTRL_LEFT', 'KEYCODE_A');
  await adb('shell', 'input', 'text', value.replace(/ /g, '%s'));
}

async function hideKeyboard() {
  if (/mInputShown=true/.test(await adb('shell', 'dumpsys', 'input_method'))) {
    await adb('shell', 'input', 'keyevent', 'KEYCODE_BACK');
  }
}

export async function openFixtureChat() {
  await waitText('云端服务器地址');
  await input(0, apiUrl);
  await input(1, 'mobile-test@example.test');
  // A full software keyboard can move the password field out of the accessibility tree.
  await hideKeyboard();
  await input(2, 'local-test');
  await hideKeyboard();
  await tap('我已阅读并同意用户协议');
  await tap('登录并查看');
  await waitFor(async () => {
    const screen = await nodes();
    // Dismiss the system prompt without saving fixture credentials or changing autofill preferences.
    if (screen.some(node => node['resource-id'] === 'android:id/autofill_save_no')) {
      await adb('shell', 'input', 'keyevent', 'KEYCODE_BACK');
      return false;
    }
    return screen.some(node => node.package === applicationId && node['content-desc'] === '聊天消息');
  }, 'chat composer');
  await waitFor(async () => (await hasText('P2P')) || (await hasText('Relay')), 'chat connected');
}

export async function hasText(text) {
  return (await nodes()).some((node) => node.text?.includes(text) || node['content-desc']?.includes(text));
}

export async function waitText(text) { await waitFor(() => hasText(text), text); }

export async function screenshot(name) {
  const { stdout } = await exec('adb', ['-s', serial, 'exec-out', 'screencap', '-p'], {
    encoding: 'buffer', maxBuffer: 16 * 1024 * 1024,
  });
  await writeFile(path.join(output, `${name}.png`), stdout);
}

export async function appErrorLogs() {
  const pid = await adb('shell', 'pidof', applicationId);
  if (!/^\d+$/.test(pid)) throw new Error('Test application is no longer running');
  return adb('logcat', '-d', '-t', '1000', `--pid=${pid}`, '-s', 'ReactNativeJS:E', 'AndroidRuntime:E');
}

export async function send(text, { steer = false, dismissKeyboard = true } = {}) {
  const operation = steer ? 'steer' : 'send';
  const count = (await serverState()).operations.filter((entry) => entry.operation === operation).length;
  await input('聊天消息', text);
  await tap(steer ? '补充消息' : '发送消息');
  if (dismissKeyboard) await hideKeyboard();
  await waitFor(async () => (await serverState()).operations.filter((entry) => entry.operation === operation).length
    === count + 1, `PC received ${operation}`);
}

export async function prepare() {
  if (!isolatedFixture && process.env.ANDROID_CHAT_DISPOSABLE !== '1') {
    throw new Error('Set ANDROID_CHAT_DISPOSABLE=1 for a disposable emulator.');
  }
  await mkdir(output, { recursive: true });
  const fixture = await serverState();
  if (fixture.threads[0]?.id !== 'demo-chat' || fixture.operations.length) {
    throw new Error('Start a fresh local mobile-fixture.mjs before running this test.');
  }
  await waitFor(async () => (await adb('shell', 'getprop', 'sys.boot_completed')) === '1', 'emulator boot');
  await prepareHierarchy({ adb, output });
  const sha256 = createHash('sha256').update(await readFile(apk)).digest('hex');
  if (process.env.ANDROID_CHAT_INSTALLED === '1') {
    const installed = (await adb('shell', 'pm', 'path', applicationId)).replace(/^package:/, '');
    if (!/^\/data\/app\/[A-Za-z0-9_=~.\/-]+\/base\.apk$/.test(installed)) {
      throw new Error('Installed fixture APK path is unavailable');
    }
    const digest = (await adb('shell', 'sha256sum', installed)).split(/\s+/)[0];
    if (digest !== sha256) throw new Error('Installed APK differs from the tested artifact');
  } else await adb('install', '-r', apk);
  // Only an explicitly disposable emulator or the separate fixture package may be cleared.
  await adb('shell', 'pm', 'clear', applicationId);
  if (Number(await adb('shell', 'getprop', 'ro.build.version.sdk')) >= 33) {
    await adb('shell', 'pm', 'grant', applicationId, 'android.permission.POST_NOTIFICATIONS');
  }
  await adb('reverse', `tcp:${apiPort}`, `tcp:${apiPort}`);
  if (!isolatedFixture) await adb('logcat', '-c');
  await adb('shell', 'am', 'start', '-n', activity);
  return { serial, apk, sha256,
    android: await adb('shell', 'getprop', 'ro.build.version.release'),
    api: await adb('shell', 'getprop', 'ro.build.version.sdk'),
    model: await adb('shell', 'getprop', 'ro.product.model') };
}
