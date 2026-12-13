import { expect, test } from '@playwright/test';
import { dragCenter, expectPan, positions, rootCenter } from './mind-map-pan';
import { cloudStorage, enter, logicSheet, preferences, pressAndHold, screenshot, startWeb } from './mind-map-support';

for (const mode of ['local', 'web'] as const) {
  test(mode + ' pans the entire logic chart by its center topic without editing it', async ({ page }) => {
    const storage = cloudStorage();
    await preferences(page, 14, false);
    if (mode === 'web') await startWeb(page, storage);
    const map = await enter(page, mode);
    await logicSheet(page);
    if (mode === 'web') await expect(map.locator('#status')).toHaveText('已同步');
    const revision = storage.revision;
    await dragCenter(page, mode);
    const after = await positions(page);
    await map.locator('#sheets button').first().click();
    await map.locator('#sheets button').last().click();
    await expectPan(page, after, { x: 0, y: 0 });
    expect(storage.revision).toBe(revision);
    await map.locator('#undo').click();
    await expect(map.locator('#sheets button')).toHaveCount(1);
  });
}

test('repeated root drags stay under the pointer at reduced zoom and preserve click and double-click',
  async ({ page }) => {
    await preferences(page, 14, false);
    const map = await enter(page, 'local');
    await logicSheet(page);
    await map.locator('#zoomOut').click();
    await map.locator('#zoomOut').click();
    await map.locator('.me-main .me-tpc').first().click();
    const root = map.locator('.me-root .me-tpc');
    const before = await positions(page);
    const start = await rootCenter(page);
    await page.mouse.move(start.x, start.y);
    for (const point of [{ x: 304, y: -200 }, { x: -105, y: 41 }]) {
      await page.mouse.down();
      await page.mouse.move(start.x + point.x, start.y + point.y, { steps: 5 });
      await page.mouse.up();
      await expectPan(page, before, point);
      if (point.x > 0) {
        await page.keyboard.press('Control+PageUp');
        await page.keyboard.press('Control+PageDown');
        await expectPan(page, before, point);
      }
    }
    await expect(map.locator('#input-box')).toHaveCount(0);
    await expect(map.locator('.topic-toolbar')).toBeHidden();
    await root.click();
    await expect(map.locator('.topic-toolbar')).toBeVisible();
    await root.dblclick();
    await expect(map.locator('#input-box')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(root).toHaveClass(/selected/);
  });

test.describe('phone', () => {
  test.use({ viewport: { width: 393, height: 810 }, hasTouch: true, isMobile: true });
  test('adding a second finger while panning zooms from the current touch position', async ({ page }) => {
    await preferences(page, 14, false);
    await startWeb(page);
    const map = await enter(page, 'phone');
    await logicSheet(page);
    const zoom = async () => parseInt(await map.locator('#zoom span').innerText(), 10);
    const initial = await zoom();
    const start = await rootCenter(page);
    const anchor = { x: start.x, y: start.y + 55, id: 1 };
    const second = (gap: number) => ({ x: start.x, y: anchor.y + gap, id: 2 });
    const session = await page.context().newCDPSession(page);
    const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', ...touchPoints: typeof anchor[]) =>
      session.send('Input.dispatchTouchEvent', { type, touchPoints });
    try {
      await touch('touchStart', { ...start, id: 1 });
      await touch('touchMove', anchor);
      await touch('touchStart', anchor, second(80));
      await touch('touchMove', anchor, second(120));
    } finally {
      await touch('touchEnd');
      await session.detach();
    }
    expect(Math.abs(await zoom() - initial * 1.5)).toBeLessThan(2);
    await map.locator('.me-root .me-tpc').tap();
    await expect(map.locator('#input-box')).toHaveCount(0);
    await expect(map.locator('#menu')).toBeHidden();
  });

  for (const dark of [false, true]) {
    test('pans from the center, keeps the long press menu and does not edit ' + dark, async ({ page }) => {
      const label = dark ? 'phone-dark' : 'phone-light';
      await preferences(page, dark ? 18 : 14, dark);
      await startWeb(page);
      const map = await enter(page, 'phone');
      await logicSheet(page);
      await expect(map.locator('#status')).toHaveText('已同步');
      const start = await rootCenter(page);
      const before = await positions(page);
      await screenshot(page, label + '-before');
      const session = await page.context().newCDPSession(page);
      await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [start] });
      try {
        for (const dy of [4, 12, 32, 72, 96]) {
          const touchPoints = [{ x: start.x + dy / 2, y: start.y + dy }];
          await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints });
        }
      } finally {
        await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await session.detach();
      }
      await expectPan(page, before, { x: 48, y: 96 });
      await expect(map.locator('#menu')).toBeHidden();
      await expect(map.locator('#input-box')).toHaveCount(0);
      await screenshot(page, label + '-after');
      await pressAndHold(page, map.locator('.me-root .me-tpc'));
      await expect(map.locator('#menu [data-action=add]')).toBeVisible();
    });
  }
});
