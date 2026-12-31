import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect as baseExpect } from '@playwright/test';

const expect = baseExpect.configure({ timeout: 18_000 });

async function placement(id) {
  const base = join(process.env.LOCALAPPDATA, 'dev.codex.switch.display-test.' + id);
  const filename = join(base, 'android-display-1.json');
  try { return JSON.parse(await readFile(filename, 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}

const clientSize = page => page.evaluate(() => [innerWidth, innerHeight]);

export async function expectSavedMode(id, maximized) {
  await expect.poll(async () => (await placement(id))?.maximized).toBe(maximized);
}

export async function verifyPlacement(child, id, invokeWindow) {
  const size = await clientSize(child);
  const origin = await invokeWindow(child, 'outer_position');
  await expect.poll(async () => {
    const saved = await placement(id);
    return !!saved && !saved.maximized && Math.abs(saved.x - origin.x) < 2 && Math.abs(saved.y - origin.y) < 2
      && Math.abs(saved.width - size[0]) < 2 && Math.abs(saved.height - size[1]) < 2;
  }).toBe(true);
  return size;
}

async function rejoin(child) {
  const tab = child.getByRole('tab');
  await expect(tab.locator('..').getByRole('button')).toBeEnabled();
  await tab.click({ button: 'right' });
  await child.getByRole('menuitem', { name: '移回主页面' }).click();
  await expect.poll(() => child.isClosed()).toBe(true);
}

/** A second restore catches a saved normal size overwritten by the first maximized frame. */
export async function restoreMaximized(open, id, invokeWindow) {
  const first = await open();
  const original = await verifyPlacement(first, id, invokeWindow);
  await invokeWindow(first, 'toggle_maximize');
  await expectSavedMode(id, true);
  await rejoin(first);
  const next = await open();
  await expect.poll(() => invokeWindow(next, 'is_maximized')).toBe(true);
  await rejoin(next);
  const last = await open();
  await expect.poll(() => invokeWindow(last, 'is_maximized')).toBe(true);
  await invokeWindow(last, 'toggle_maximize');
  await expect.poll(() => invokeWindow(last, 'is_maximized')).toBe(false);
  await expect.poll(() => clientSize(last)).toEqual(original);
  await verifyPlacement(last, id, invokeWindow);
  console.log('Two maximized restores kept the last normal window size.');
  return last;
}
