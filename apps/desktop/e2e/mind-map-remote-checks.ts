import { expect, type Page } from '@playwright/test';
import { dragCenter } from './mind-map-pan';
import { verifyImage } from './mind-map-images';
import { captures, editTitle, editor, limitCaptures, logicSheet, mapEntry, pressAndHold, screenshot,
  verifyDirection } from './mind-map-support';

async function verifyRemoteSheetActions(page: Page, label: string) {
  const map = editor(page);
  await map.locator('[data-action=sheetMenu]').click();
  await expect(map.locator('#menu [data-action=pasteSheet]')).toBeDisabled();
  await map.locator('#menu [data-action=copySheet]').click();
  await map.locator('[data-action=sheetMenu]').click();
  await map.locator('#menu [data-action=pasteSheet]').click();
  await expect(map.locator('#sheets button')).toHaveCount(3);
  await map.locator('[data-action=sheetMenu]').click();
  await map.locator('#menu [data-action=saveSheetAs]').click();
  await expect(map.locator('#modal strong')).toHaveText('逻辑图 2.xmind');
  await screenshot(page, label + '-sheet-export');
  await map.locator('#modal [data-action=cancel]').click();
  await map.locator('#undo').click();
  await expect(map.locator('#sheets button')).toHaveCount(2);
}

export async function checkRemoteMindMap(page: Page, dark: boolean) {
  const reads = () => page.evaluate(() =>
    window.remoteGuiFixture.commands.filter(command => command === 'cloud_mind_map_limits').length);
  const label = dark ? 'desktop-remote-dark' : 'desktop-remote-light';
  const chat = page.locator('.gui-remote-workspace:visible .chat-connection-status');
  await expect(chat).toContainText('Relay', { timeout: 20_000 });
  const discover = page.getByRole('button', { name: 'Office PC · 发现' });
  await discover.click();
  await mapEntry(page).click();
  const map = editor(page);
  await logicSheet(page);
  await verifyDirection(page, false);
  await expect(map.locator('#status')).toHaveText('已同步');
  await screenshot(page, label + '-logic');
  await page.locator('iframe[title="思维导图"]').screenshot({ path: captures + label + '-editor.png' });
  await dragCenter(page, label);
  await map.locator('#fit').click();
  await editTitle(page, '远程协作');
  await map.locator('.rhs .me-tpc').first().click({ button: 'right' });
  await expect(map.locator('#menu [data-action=grouping]')).toBeVisible();
  const items = map.locator('#menu button');
  const commands = await items.allTextContents();
  await screenshot(page, label + '-menu');
  await page.keyboard.press('Escape');
  await pressAndHold(page, map.locator('.rhs .me-tpc').first());
  await expect(items).toHaveText(commands);
  await page.keyboard.press('Escape');
  await map.locator('#tabs [data-action=canvas]').click();
  await map.locator('[name=direction]').selectOption('left');
  await expect(map.locator('#status')).toHaveText('已同步');
  await verifyDirection(page, true);
  await screenshot(page, label + '-canvas');
  const panel = map.locator('#properties');
  await panel.hover();
  await page.mouse.wheel(0, 3000);
  await expect(panel.locator('[data-action=reset]')).toBeInViewport();
  await screenshot(page, label + '-scrolled');
  await verifyRemoteSheetActions(page, label);
  await verifyImage(page, label, false);
  expect(await reads()).toBe(1);
  await map.locator('#back').click();
  await discover.click();
  await expect(chat).toContainText('Relay', { timeout: 20_000 });
  await discover.click();
  await mapEntry(page).click();
  await expect(map.locator('.me-root .text')).toHaveText('远程协作');
  await expect(map.locator('#sheets button')).toHaveCount(2);
  await verifyDirection(page, true);
  await expect.poll(reads).toBe(2);
  const cached = await page.evaluate(() => {
    const key = Object.keys(localStorage).find(name =>
      name.startsWith('remoteai.mind-map.v1:') && name.endsWith(':limits'));
    return key && JSON.parse(localStorage.getItem(key)!);
  });
  expect(cached).toMatchObject({ mindMapAttachmentMaxMiB: 32, mindMapNodeLimit: 6000 });
  await screenshot(page, label + '-restored');
  await page.screenshot({ path: limitCaptures + label + '.png', animations: 'disabled' });
}
