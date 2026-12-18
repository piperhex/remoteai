import { expect, type Page } from '@playwright/test';
import { closeLibraryFile } from './library-navigation';
import { dragCenter } from './mind-map-pan';
import { verifyImage } from './mind-map-images';
import { captures, editTitle, editor, limitCaptures, logicSheet, mapEntry, newFile, openFirstMap, pressAndHold,
  screenshot, verifyDirection, waitForFiles } from './mind-map-support';

async function verifyRemoteSidebar(page: Page, label: string) {
  const map = editor(page);
  const files = page.locator('.mind-map-library');
  await map.getByRole('button', { name: '收起文件列表' }).click();
  await expect(files).toBeHidden();
  await expect(map.locator('.me-root .text')).toHaveText('远程协作');
  await screenshot(page, label + '-collapsed');
  await map.getByRole('button', { name: '展开文件列表' }).click();
  await expect(files.locator('.mind-map-row[aria-current=true]')).toBeVisible();
  await expect(map.locator('#status')).toHaveText('已同步');
  await screenshot(page, label + '-sidebar-restored');
}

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

async function verifyRemoteFiles(page: Page, label: string) {
  const map = editor(page);
  const topics = map.locator('.me-main .me-tpc');
  await topics.first().click();
  await expect(topics.first().locator('img')).toBeVisible();
  await screenshot(page, label + '-sibling');
  await topics.first().locator('.quick-add[data-action=addSibling]').click();
  await map.locator('#input-box').fill('远程新增的同级');
  await page.keyboard.press('Enter');
  await expect(topics.nth(1).locator('.text')).toHaveText('远程新增的同级');
  await closeLibraryFile(page);
  await waitForFiles(page);
  await newFile(page, '远程测试');
  await expect(map.locator('#undo')).toBeDisabled();
  await expect(map.locator('.me-tpc')).toHaveCount(1);
  await map.locator('#templates [data-layout=down]').click();
  await closeLibraryFile(page);
  await waitForFiles(page);
  await expect(page.locator('.mind-map-rows [data-file]')).toHaveCount(2);
  await expect(page.locator('.mind-map-rows .map-cover img')).toHaveCount(2);
  await screenshot(page, label + '-library');
  await page.locator('.mind-map-rows').getByRole('button', { name: '未命名导图', exact: true }).click();
  await expect(map.locator('#sheets button')).toHaveCount(2);
  await expect(topics.nth(1).locator('.text')).toHaveText('远程新增的同级');
  await expect(map.locator('.me-root .text')).toHaveText('远程协作');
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
  await openFirstMap(page);
  await logicSheet(page);
  await verifyDirection(page, false);
  await expect(map.locator('#status')).toHaveText('已同步');
  await screenshot(page, label + '-logic');
  await page.locator('iframe[title="思维导图"]').screenshot({ path: captures + label + '-editor.png' });
  await dragCenter(page, label);
  await map.locator('#fit').click();
  await editTitle(page, '远程协作');
  await verifyRemoteSidebar(page, label);
  await map.locator('.rhs .me-tpc').first().click({ button: 'right' });
  await expect(map.locator('#menu [data-action=grouping]')).toBeVisible();
  const items = map.locator('#menu button');
  const commands = await items.allTextContents();
  await screenshot(page, label + '-menu');
  await page.keyboard.press('Escape');
  await pressAndHold(page, map.locator('.rhs .me-tpc').first());
  await expect(items).toHaveText(commands);
  await page.keyboard.press('Escape');
  const inspector = map.locator('#inspector-panel');
  if (!await inspector.isVisible()) await map.locator('#inspector').click();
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
  await map.locator('#tabs [data-action=close]').click();
  await verifyRemoteSheetActions(page, label);
  await verifyImage(page, label, false);
  expect(await reads()).toBe(1);
  await closeLibraryFile(page);
  await expect(page.locator('.mind-map-rows')).toBeVisible();
  await screenshot(page, label + '-files');
  await page.locator('.mind-map-heading button').first().click();
  await discover.click();
  await expect(chat).toContainText('Relay', { timeout: 20_000 });
  await discover.click();
  await mapEntry(page).click();
  await openFirstMap(page);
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
  await verifyRemoteFiles(page, label);
  await closeLibraryFile(page);
  await waitForFiles(page);
  await page.locator('.mind-map-heading button').first().click();
  await discover.click();
  await expect(chat).toContainText('Relay', { timeout: 20_000 });
}
