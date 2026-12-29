import { expect } from '@playwright/test';
import { execFile } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

const app = 'com.codexswitch.mobile.loungeimagestest';
const fixture = 'tcp:1497';
const output = '../../.codex-tmp/lounge-recovery';
const run = promisify(execFile);
const options = { windowsHide: true, timeout: 30_000, maxBuffer: 12 * 1024 * 1024 };

/** Only the standalone lounge-images fixture is allowed to receive test input. */
export function imageDevice(serial: string) {
  const adb = async (...args: string[]) => (await run('adb', ['-s', serial, ...args], options)).stdout.trim();
  const shell = (...args: string[]) => adb('shell', '-n', ...args);
  const scale = () => shell('settings', 'get', 'system', 'font_scale');
  async function foreground() {
    const windows = await shell('dumpsys', 'window');
    const focused = windows.split('\n').find(line => line.includes('mCurrentFocus='));
    expect(focused, 'Stop before sending input outside the image fixture').toContain(app + '/');
  }

  async function find(label: string, count = 1, enabled?: boolean) {
    let bounds: number[] = [];
    await expect(async () => {
      await foreground();
      const xml = await adb('exec-out', 'uiautomator', 'dump', '/dev/tty');
      const items = [...xml.matchAll(/<node\b[^>]*>/g)].map(([node]) =>
        Object.fromEntries([...node.matchAll(/([\w-]+)="([^"]*)"/g)].map(m => [m[1], m[2]])));
      const matches = items.filter(item => item.package === app
        && (enabled === undefined || item.enabled === String(enabled))
        && [item.text, item['content-desc']].some(value => value?.includes(label)));
      expect(matches.length, 'Missing Android control ' + label).toBeGreaterThanOrEqual(count);
      bounds = matches.at(-1)!.bounds.match(/\d+/g)!.map(Number);
      expect(bounds).toHaveLength(4);
    }).toPass({ timeout: 14_000, intervals: [300] });
    return bounds;
  }

  async function tap(label: string) {
    const [left, top, right, bottom] = await find(label);
    await foreground();
    await shell('input', 'tap', String((left + right) >> 1), String((top + bottom) >> 1));
    await delay(400);
  }

  async function press(key: 'DPAD_LEFT' | 'DPAD_RIGHT' | 'BACK') {
    await foreground();
    await shell('input', 'keyevent', 'KEYCODE_' + key);
    await delay(400);
  }

  async function capture(name: string) {
    await foreground();
    const args = ['-s', serial, 'exec-out', 'screencap', '-p'];
    const { stdout } = await run('adb', args, { ...options, encoding: 'buffer' });
    await foreground();
    await writeFile(join(output, 'android-' + name + '.png'), stdout);
    // Read the PNG header so assertions use the current device's physical display size.
    return { width: stdout.readUInt32BE(16), height: stdout.readUInt32BE(20) };
  }

  async function verify(port: number, font: string, exercise: () => Promise<void>) {
    await mkdir(output, { recursive: true });
    expect(await shell('getprop', 'ro.kernel.qemu')).not.toBe('1');
    expect(await shell('pm', 'path', app)).toContain('package:');
    expect(await adb('reverse', '--list')).not.toContain(fixture);
    const original = await scale();
    await adb('reverse', '--no-rebind', fixture, 'tcp:' + port);
    try {
      await shell('am', 'force-stop', app);
      expect(await shell('pm', 'clear', app)).toBe('Success');
      await shell('settings', 'put', 'system', 'font_scale', font);
      expect(await scale()).toBe(font);
      await shell('am', 'start', '-W', '-n', app + '/com.codexswitch.mobile.MainActivity');
      await exercise();
    } finally {
      await shell('am', 'force-stop', app).catch(() => {});
      try {
        if (original === 'null') await shell('settings', 'delete', 'system', 'font_scale');
        else await shell('settings', 'put', 'system', 'font_scale', original);
        expect(await scale()).toBe(original);
      } finally { await adb('reverse', '--remove', fixture); }
    }
  }
  return { find, tap, press, capture, verify };
}
