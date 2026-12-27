// WebView2 receives captured events in CSS pixels, while native windows move in physical desktop pixels.
import { expect as baseExpect } from '@playwright/test';

const expect = baseExpect.configure({ timeout: 4000 });
const tabs = page => page.getByRole('tab');

export function layout(page) {
  return page.evaluate(() => window.__TAURI_INTERNALS__.invoke('android_workspace', {
    request: { scope: 'local', actor: 'main', action: { kind: 'inspect' } },
  }));
}

export async function dragFrom(page, index = 0) {
  const tab = tabs(page).nth(index);
  // A reorder changes the DOM before the previous insertion transform has
  // necessarily left the compositor. Wait for a stable, hit-testable tab.
  await tab.hover();
  const box = await tab.boundingBox();
  const start = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  const outer = await tab.locator('..').boundingBox();
  const strip = await page.getByRole('tablist').boundingBox();
  await page.mouse.down();
  return { ...start, grab: { x: start.x - outer.x, y: start.y - strip.y } };
}

export async function geometry(page) {
  return page.evaluate(async () => {
    const origin = await window.__TAURI_INTERNALS__.invoke('plugin:window|inner_position');
    return { ...origin, scale: window.devicePixelRatio };
  });
}

export async function moveTo(page, point) {
  const { x, y, scale } = await geometry(page);
  await page.mouse.move((point.x - x) / scale, (point.y - y) / scale);
}

export async function expectAnchored(page, point, grab) {
  await expect.poll(async () => {
    const origin = await geometry(page);
    const strip = await page.getByRole('tablist').boundingBox();
    const x = origin.x + origin.scale * (strip.x + grab.x);
    const y = origin.y + origin.scale * (strip.y + grab.y);
    return Math.max(Math.abs(point.x - x), Math.abs(point.y - y));
  }, { message: 'Keep the captured point of the detached tab under the pointer' }).toBeLessThan(5);
}

async function dock(from, to) {
  const target = await geometry(to);
  const box = await to.getByRole('tablist').boundingBox();
  await moveTo(from, { x: target.x + (box.x + 4) * target.scale, y: target.y + (box.y + 10) * target.scale });
  await expect(to.getByLabel('松开以插入标签')).toBeVisible();
}

export async function preview(from, to, index = 0) {
  await dragFrom(from, index);
  await dock(from, to);
}

export async function reuseWindow(main, child) {
  const before = await layout(main);
  const source = before.windows.find(view => view.id !== 'main');
  const origin = await geometry(child);
  const destination = await geometry(main);
  const strip = await main.getByRole('tablist').boundingBox();
  const dockY = destination.y + destination.scale * strip.y;
  const point = { x: origin.x + 160, y: origin.y + 200 };
  if (Math.abs(point.y - dockY) < 120) point.y += 160;
  const follow = async () => {
    await moveTo(child, point);
    await expect.poll(async () => (await layout(main)).drag?.floating).toBe(source.id);
    await expectAnchored(child, point, grab);
    expect((await layout(main)).windows).toEqual(before.windows);
  };
  const { grab } = await dragFrom(child);
  await follow();
  await dock(child, main);
  await follow();
  await dock(child, main);
  await child.keyboard.press('Escape');
  await child.mouse.up();
  await expect.poll(() => layout(main)).toEqual(before);
  await expect.poll(() => geometry(child)).toEqual(origin);
  await expect(child.locator('canvas[data-ready=true]')).toBeVisible();
  await expect(main.locator('[data-tab-dock-preview]')).toHaveCount(0);
  console.log('Single-tab window followed, docked, undocked and returned to its initial position on Escape.');

  await dragFrom(child);
  await follow();
  await dock(child, main);
}
