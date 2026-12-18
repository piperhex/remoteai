import { expect, test, type Page } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { closeLibraryFile } from './library-navigation';
import { captures, editTitle, editor, enter, logicSheet, mapEntry, preferences, pressAndHold,
  screenshot, startWeb, verifyDirection } from './mind-map-support';

async function menuParity(page: Page, label: string) {
  const map = editor(page);
  const topic = map.locator('.me-main .me-tpc').first();
  const actions = () => map.locator('#menu button').evaluateAll(items => items.map(item => item.dataset.action));
  await topic.click({ button: 'right' });
  const menu = await actions();
  expect(menu).toContain('grouping');
  await page.keyboard.press('Escape');
  await pressAndHold(page, topic);
  expect(await actions()).toEqual(menu);
  await screenshot(page, label + '-long-press');
  await map.locator('#menu [data-action=note]').click();
  await map.locator('#modal textarea').fill('先确定范围，再做原型。');
  await map.locator('#modal .primary').click();
  await expect(topic.locator('.icons')).toContainText('✎');
}

async function switchDirection(page: Page, label: string) {
  const map = editor(page);
  const panel = map.locator('#inspector-panel');
  if (!await panel.isVisible()) await map.locator('#inspector').click();
  await map.locator('#tabs [data-action=canvas]').click();
  await map.locator('[name=direction]').selectOption('left');
  await verifyDirection(page, true);
  await screenshot(page, label + '-left-canvas');
  const body = map.locator('#properties');
  await body.hover();
  await page.mouse.wheel(0, 3000);
  await expect(body.locator('[data-action=reset]')).toBeInViewport();
  await screenshot(page, label + '-scrolled');
  await map.locator('#tabs [data-action=close]').click();
}

async function sheets(page: Page) {
  const map = editor(page);
  const options = map.locator('[data-action=sheetMenu]');
  await options.click();
  await map.locator('#menu [data-action=rename]').click();
  await map.locator('#modal input').fill('产品规划');
  await map.locator('#modal .primary').click();
  await options.click();
  await map.locator('#menu [data-action=duplicate]').click();
  await expect(map.locator('#sheets button')).toHaveCount(3);
  await expect(map.locator('#sheets [aria-selected=true]')).toHaveText('产品规划 2');
  await options.click();
  await map.locator('#menu [data-action=moveLeft]').click();
  await expect(map.locator('#sheets button').nth(1)).toHaveText('产品规划 2');
  await options.click();
  await map.locator('#menu [data-action=deleteSheet]').click();
  await map.locator('#modal .destructive').click();
  await expect(map.locator('#sheets button')).toHaveCount(2);
  await map.locator('#undo').click();
  await expect(map.locator('#sheets button')).toHaveCount(3);
  await page.keyboard.press('Control+y');
  await expect(map.locator('#sheets button')).toHaveCount(2);
  await expect(map.locator('#sheets [aria-selected=true]')).toHaveText('产品规划');
}

for (const [mode, width, height, size, dark] of [
  ['local', 1440, 940, 14, false], ['local', 980, 780, 20, true],
  ['web', 1440, 940, 14, false], ['web', 1024, 768, 20, true],
  ['phone', 390, 844, 14, false], ['phone', 390, 844, 18, true], ['phone', 320, 710, 18, true],
] as const) {
  const label = [mode, width, size, dark ? 'dark' : 'light'].join('-');
  test.describe(label, () => {
    test.use({ viewport: { width, height }, hasTouch: true });
    test('save, switch, copy, undo and restore independent diagrams', async ({ page }) => {
      const errors: string[] = [];
      page.on('pageerror', error => errors.push(error.message));
      await preferences(page, size, dark);
      const serverDocument = mode === 'local' ? undefined : await startWeb(page);
      const map = await enter(page, mode);
      await expect(map.locator('#templates')).toBeVisible();
      await screenshot(page, label + '-start');
      await logicSheet(page);
      await verifyDirection(page, false);
      if (serverDocument) await expect(map.locator('#status')).toHaveText('已同步');
      await screenshot(page, label + '-logic');
      await editTitle(page, '新产品计划');
      await menuParity(page, label);
      await switchDirection(page, label);
      await sheets(page);
      await map.locator('[data-action=sheets]:visible, #sheets [aria-selected=false]:visible').first().click();
      const first = map.locator('#menu [data-action=sheet]').first();
      if (await first.isVisible()) await first.click();
      await expect(map.locator('#sheets [aria-selected=true]')).toHaveText('思维导图');
      await expect(map.locator('.me-tpc')).toHaveCount(1);
      await map.locator('h1').click();
      await map.locator('#menu [data-action=sheet]').nth(1).click();
      await expect(map.locator('.me-root .text')).toHaveText('新产品计划');
      if (serverDocument) {
        await expect(map.locator('#status')).toHaveText('已同步');
        expect(serverDocument()?.id).toBe('remoteai_workbook_v2');
      }
      await closeLibraryFile(page);
      await expect(page.locator('.mind-map-rows')).toBeVisible();
      await page.locator('.mind-map-heading button').first().click();
      await expect(mapEntry(page)).toBeVisible();
      await enter(page, mode);
      await expect(map.locator('#sheets [aria-selected=true]')).toHaveText('产品规划');
      await expect(map.locator('.me-root .text')).toHaveText('新产品计划');
      await verifyDirection(page, true);
      await expect(map.locator('.me-tpc .icons')).toHaveCount(1);
      await screenshot(page, label + '-restored');
      expect(errors).toEqual([]);
    });
  });
}

test('downloads a complete picture and reimports the real multi-sheet archive', async ({ page }) => {
  await preferences(page, 14, false);
  const map = await enter(page, 'local');
  await logicSheet(page);
  await mkdir(captures, { recursive: true });
  for (const [action, file] of [['exportPng', 'logic.png'], ['exportMd', 'logic.md'], ['exportXmind', 'logic.xmind']]) {
    await map.locator('#export').click();
    const option = map.locator('[data-action=' + action + ']');
    const [download] = await Promise.all([page.waitForEvent('download'), option.click()]);
    expect(download.suggestedFilename().endsWith('.' + file.split('.')[1])).toBe(true);
    await download.saveAs(captures + file);
  }
  await map.locator('[data-action=newSheet]').click();
  const option = map.locator('[data-action=importXmind]');
  const [picker] = await Promise.all([page.waitForEvent('filechooser'), option.click()]);
  await picker.setFiles(captures + 'logic.xmind');
  await expect(map.locator('#modal li')).toHaveCount(2);
  await screenshot(page, 'local-import');
  await map.locator('#modal .primary').click();
  await expect(map.locator('#sheets button')).toHaveCount(4);
  await map.locator('#sheets button').last().click();
  await expect(map.locator('.rhs .me-tpc')).toHaveCount(4);
  await screenshot(page, 'local-imported');
});
