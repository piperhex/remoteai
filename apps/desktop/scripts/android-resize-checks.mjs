import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { expect as baseExpect } from '@playwright/test';

const run = promisify(execFile);
const expect = baseExpect.configure({ timeout: 15_000 });
const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT;
const candidate = sdk && join(sdk, 'platform-tools', 'adb.exe');
const adb = candidate && existsSync(candidate) ? candidate : 'adb';

async function displaySize(serial, id) {
  const { stdout } = await run(adb, ['-s', serial, 'shell', 'wm', 'size', '-d', String(id)],
    { windowsHide: true, timeout: 10_000 });
  return stdout.trim();
}

async function drag(page, canvas, change, shot) {
  const { edge, dx, dy, width, height } = change;
  const handle = page.locator('[data-resize="' + edge + '"]');
  await expect(handle).toBeInViewport({ ratio: .999 });
  const box = await handle.boundingBox();
  const scale = await canvas.evaluate(el => ({ x: el.clientWidth / el.width, y: el.clientHeight / el.height }));
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx * scale.x, y + dy * scale.y, { steps: 8 });
  await expect(page.locator('output[aria-label="分辨率"]')).toHaveText(width + ' × ' + height);
  await shot(edge);
  await page.mouse.up();
  await expect.poll(() => canvas.evaluate(el => [el.width, el.height])).toEqual([width, height]);
}

/** Check the Android display itself, the rendered video and the real Tauri session independently. */
export async function verifyResolution(page, { serial, app, state, output }) {
  if (app !== 'com.google.android.calculator') throw new Error('Select Google Calculator for the resize check.');
  const primary = await displaySize(serial, 0);
  const shot = name => page.screenshot({ path: join(output, 'resize-' + name + '.png'),
    animations: 'disabled', caret: 'initial' });
  const search = page.getByRole('textbox', { name: '搜索应用' });
  await search.fill(app);
  await page.locator('[data-package="' + app + '"]').getByRole('button').first().click();
  await search.clear();
  await page.getByRole('button', { name: '运行中', exact: true }).click();
  const canvas = page.locator('canvas[data-ready=true]');
  await expect(canvas).toBeVisible();
  const [initial] = (await state(page)).sessions;
  expect(initial.displayId).toBeGreaterThan(0);
  expect(await displaySize(serial, initial.displayId)).toContain('720x1280');
  await page.waitForTimeout(600);
  await page.mouse.move(0, 0);
  await shot('ready');
  for (const step of [
    { edge: 'right', dx: 144, dy: -56, width: 864, height: 1280 },
    { edge: 'bottom', dx: 72, dy: -192, width: 864, height: 1088 },
    { edge: 'corner', dx: -96, dy: -128, width: 768, height: 960 },
  ]) {
    await drag(page, canvas, step, shot);
    const { width, height } = step;
    expect((await state(page)).sessions).toEqual([{ ...initial, config: { ...initial.config, width, height } }]);
    const actual = await displaySize(serial, initial.displayId);
    expect(actual).toContain(width + 'x' + height);
    expect(await displaySize(serial, 0)).toBe(primary);
    console.log('Android display', initial.displayId, step.edge, actual, 'primary unchanged');
  }
  await page.mouse.move(0, 0);
  await shot('applied');
}
