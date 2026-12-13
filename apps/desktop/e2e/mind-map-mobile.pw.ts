import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { editor, enter, logicSheet, mapEntry, preferences, pressAndHold,
  screenshot, startWeb } from './mind-map-support';

// Match the usable viewport of the physical 1080 x 2400 device at 440 dpi, excluding Android system bars.
test.use({ viewport: { width: 393, height: 810 }, hasTouch: true, isMobile: true });

async function scrollPanel(page: Page) {
  const panel = editor(page).locator('#properties');
  const area = (await panel.boundingBox())!;
  const session = await page.context().newCDPSession(page);
  try {
    // End the swipe at rest. A tap during a fling stops scrolling instead of activating the close button.
    const point = (p: number) => [{ x: area.x + 65, y: area.y + area.height * p }];
    const remaining = () => panel.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop);
    expect(await remaining()).toBeGreaterThan(0);
    for (let step = 0; step < 7 && await remaining() > 2; step++) {
      await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: point(.85) });
      for (const p of [.73, .59, .44, .30, .15]) {
        await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: point(p) });
      }
      await page.waitForTimeout(170);
      await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    }
    await expect(panel.locator('[data-action=reset]')).toBeInViewport({ ratio: 1 });
  } finally {
    await session.detach();
  }
}

async function pinch(page: Page) {
  const canvas = editor(page).locator('#canvas');
  const area = (await canvas.boundingBox())!;
  const session = await page.context().newCDPSession(page);
  const fingers = (gap: number) => [-1, 1].map((sign, id) => ({
    id, x: area.x + area.width / 2 + sign * gap, y: area.y + area.height / 6,
  }));
  const zoom = editor(page).locator('#zoom span');
  const before = parseInt(await zoom.innerText(), 10);
  await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: fingers(50) });
  try {
    for (let gap = 55; gap <= 80; gap += 5) {
      await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: fingers(gap) });
    }
  } finally {
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await session.detach();
  }
  await expect.poll(async () => parseInt(await zoom.innerText(), 10)).toBeGreaterThan(before);
  await editor(page).locator('#fit').tap();
}

async function verifyTouchSheetActions(page: Page, label: string) {
  const map = editor(page);
  await map.locator('[data-action=sheetMenu]').tap();
  await screenshot(page, label + '-sheets');
  const menuItems = map.locator('#menu button');
  const options = await menuItems.allTextContents();
  await expect(map.locator('#menu [data-action=pasteSheet]')).toBeDisabled();
  await map.locator('#menu [data-action=saveSheetAs]').tap();
  await screenshot(page, label + '-sheet-export');
  await map.locator('#modal [data-action=cancel]').tap();
  await pressAndHold(page, map.locator('#sheets button[aria-selected=true]'));
  await expect(menuItems).toHaveText(options);
  await map.locator('#menu [data-action=copySheet]').tap();
  await map.locator('[data-action=sheetMenu]').tap();
  await map.locator('#menu [data-action=pasteSheet]').tap();
  await expect(map.locator('#sheets button')).toHaveCount(3);
  await map.locator('#undo').tap();
  await expect(map.locator('#sheets button')).toHaveCount(2);
  await map.locator('[data-action=sheetMenu]').tap();
  await map.locator('#menu [data-action=duplicate]').tap();
  await expect(map.locator('#sheets button')).toHaveCount(3);
  await map.locator('#undo').tap();
  await expect(map.locator('#sheets button')).toHaveCount(2);
}

for (const [size, dark] of [[14, false], [18, true]] as const) {
  const label = 'phone-393-' + size + (dark ? '-dark' : '-light');
  test(label + ' touch, inspector, sheet menu and restore match Android', async ({ page }) => {
    await preferences(page, size, dark);
    await startWeb(page);
    const map = await enter(page, 'phone');
    await screenshot(page, label + '-entry');
    await logicSheet(page);
    await expect(map.locator('#status')).toHaveText('已同步');
    await screenshot(page, label + '-logic');
    const topic = map.locator('.rhs .me-tpc').first();
    await pressAndHold(page, topic);
    await screenshot(page, label + '-long-press');
    await map.locator('#menu [data-action=task]').tap();
    await expect(map.locator('#modal [name=progress]')).toBeVisible();
    await screenshot(page, label + '-task');
    await map.locator('#modal [data-action=cancel]').tap();
    await map.locator('#inspector').tap();
    await map.locator('#tabs [data-action=canvas]').tap();
    await expect(map.locator('[name=direction]')).toBeInViewport();
    await screenshot(page, label + '-canvas');
    await scrollPanel(page);
    await screenshot(page, label + '-scrolled');
    await map.locator('#tabs [data-action=close]').tap();
    await expect(map.locator('#inspector-panel')).toBeHidden();
    await verifyTouchSheetActions(page, label);
    await map.locator('#add').tap();
    await map.locator('#input-box').fill('RemoteAI');
    await page.keyboard.press('Enter');
    await expect(map.locator('.me-tpc .text').filter({ hasText: 'RemoteAI' })).toBeVisible();
    await expect(map.locator('#status')).toHaveText('已同步');
    await screenshot(page, label + '-edited');
    await map.locator('#back').tap();
    await expect(map.locator('#files')).toBeVisible();
    await map.locator('#back').tap();
    await expect(mapEntry(page)).toBeVisible();
    await screenshot(page, label + '-back');
    await enter(page, 'phone');
    await expect(topic).toBeVisible();
    await expect(map.locator('.me-tpc .text').filter({ hasText: 'RemoteAI' })).toBeVisible();
    await screenshot(page, label + '-restored');
    await pinch(page);
  });
}

test('mobile multi-select, editing a task and attaching an image', async ({ page }) => {
  await preferences(page, 14, false);
  await startWeb(page);
  const map = await enter(page, 'phone');
  await logicSheet(page);
  const topics = map.locator('.rhs .me-tpc');
  await topics.first().tap();
  await map.locator('#multi').tap();
  await topics.nth(1).tap();
  await expect(map.locator('.me-tpc.selected')).toHaveCount(2);
  await screenshot(page, 'phone-multi');
  await map.locator('#multi').tap();
  await topics.nth(2).tap();
  await map.locator('#more').tap();
  await map.locator('#menu [data-action=task]').tap();
  await map.locator('#modal [name=progress]').fill('65');
  await map.locator('#modal .primary').tap();
  await expect(map.locator('.tags').filter({ hasText: '65%' })).toHaveCount(1);
  const [picker] = await Promise.all([page.waitForEvent('filechooser'), map.locator('#attach').tap()]);
  await picker.setFiles({ name: 'photo.png', mimeType: 'image/png',
    buffer: readFileSync(new URL('../src-tauri/icons/32x32.png', import.meta.url)) });
  await expect(topics.nth(2).locator('img')).toHaveAttribute('src', /^data:image\/(png|jpeg|webp);base64,/);
  await expect(map.locator('footer')).toBeHidden();
  await screenshot(page, 'phone-attachments');
  await expect(map.locator('#status')).toHaveText('已同步');
  await enter(page, 'phone');
  await expect(topics.nth(2).locator('.tags')).toContainText('65%');
  await topics.nth(2).tap();
  await expect(topics.nth(2).locator('img')).toBeVisible();
  await expect(map.locator('footer')).toBeHidden();
});
