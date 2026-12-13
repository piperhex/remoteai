import { expect, test, type Locator, type Page } from '@playwright/test';
import { captures, editor, enter, logicSheet, preferences, pressAndHold,
  screenshot, startWeb } from './mind-map-support';

test.use({ hasTouch: true });

function menu(page: Page, name: string) {
  return editor(page).locator('#menu [data-action=' + name + ']');
}

async function clipboardMenu(page: Page, name: string) {
  const map = editor(page);
  const tab = map.locator('#sheets button[aria-selected=true]');
  const commands = () => map.locator('#menu button').evaluateAll(rows => rows.map(row => row.dataset.action));
  await tab.click({ button: 'right' });
  const expected = await commands();
  expect(expected).toEqual(expect.arrayContaining(['copySheet', 'pasteSheet', 'saveSheetAs', 'duplicate']));
  await page.keyboard.press('Escape');
  await pressAndHold(page, tab);
  expect(await commands()).toEqual(expected);
  await expect(menu(page, 'pasteSheet')).toBeDisabled();
  await screenshot(page, name + '-sheet-actions');
  await menu(page, 'copySheet').click();
  await map.locator('h1').click();
  await menu(page, 'sheet').first().click();
  await map.locator('[data-action=sheetMenu]').click();
  await menu(page, 'pasteSheet').click();
  await expect(map.locator('#sheets button')).toHaveText(['思维导图', '逻辑图 2', '逻辑图']);
  await expect(map.locator('#sheets [aria-selected=true]')).toHaveText('逻辑图 2');
}

async function checkSavedSheet(page: Page, name: string) {
  const map = editor(page);
  await map.locator('[data-action=sheetMenu]').click();
  await menu(page, 'saveSheetAs').click();
  await expect(map.locator('#modal strong')).toHaveText('逻辑图 2.xmind');
  await screenshot(page, name + '-single-export');
  const [download] = await Promise.all([page.waitForEvent('download'), map.locator('#modal .primary').click()]);
  expect(download.suggestedFilename()).toBe('逻辑图 2.xmind');
  const path = captures + name + '-single.xmind';
  await download.saveAs(path);
  await map.locator('[data-action=newSheet]').click();
  const [picker] = await Promise.all([page.waitForEvent('filechooser'), menu(page, 'importXmind').click()]);
  await picker.setFiles(path);
  await expect(map.locator('#modal li')).toHaveText(['逻辑图 2']);
  await map.locator('#modal .primary').click();
  await expect(map.locator('#sheets button')).toHaveCount(4);
  await expect(map.locator('.rhs .me-tpc')).toHaveCount(4);
}

for (const [mode, width, height] of [['local', 1250, 845], ['web', 1200, 800], ['phone', 393, 810]] as const) {
  test.describe('individual sheets on ' + mode, () => {
    test.use({ viewport: { width, height }, isMobile: mode === 'phone' });
    test('copies a sheet to a chosen position and exports and restores just that sheet', async ({ page }) => {
      await preferences(page, 14, false);
      if (mode !== 'local') await startWeb(page);
      await enter(page, mode);
      await logicSheet(page);
      await clipboardMenu(page, mode);
      await checkSavedSheet(page, mode);
      const map = editor(page);
      await page.keyboard.press('Control+z');
      await expect(map.locator('#sheets button')).toHaveCount(3);
      await page.keyboard.press('Control+z');
      await expect(map.locator('#sheets button')).toHaveCount(2);
    });
  });
}

test('edits outline levels, drags branches, folds all and applies a style to a single level', async ({ page }) => {
  await preferences(page, 14, false);
  const map = await enter(page, 'local');
  await logicSheet(page);
  await map.locator('.rhs .me-tpc').first().click({ button: 'right' });
  await menu(page, 'quickStyle').click();
  await menu(page, 'important').click();
  await map.locator('#properties details').filter({ hasText: '快捷样式' }).locator('summary').click();
  await map.locator('[data-action=styleLevel]').click();
  const backgrounds = await map.locator('.rhs .me-tpc').evaluateAll(items =>
    items.map(item => getComputedStyle(item).backgroundColor));
  expect(new Set(backgrounds).size).toBe(1);
  expect(backgrounds[0]).toBe('rgb(181, 47, 59)');
  await screenshot(page, 'local-quick-style');
  await page.keyboard.press('Control+f');
  const rows = map.locator('.outline-entry > button:first-child');
  await rows.nth(2).click();
  await page.keyboard.press('Tab');
  await expect(rows.nth(2)).toHaveAttribute('style', /--level: 2/);
  await page.keyboard.press('Shift+Tab');
  await expect(rows.nth(2)).toHaveAttribute('style', /--level: 1/);
  await page.keyboard.press('Enter');
  await map.locator('#modal input').fill('集成测试');
  await page.keyboard.press('Enter');
  await expect(rows.nth(3)).toBeFocused();
  await page.keyboard.press('Alt+ArrowUp');
  await expect(rows.nth(2)).toHaveText('集成测试');
  await rows.last().dragTo(rows.nth(2));
  await expect(rows.nth(3)).toHaveAttribute('style', /--level: 2/);
  await page.keyboard.press('Control+Alt+/');
  await expect(map.locator('.me-epd:not(.minus)')).toHaveText('1');
  await screenshot(page, 'local-folded-outline');
  await page.keyboard.press('Control+Alt+/');
  await expect(map.locator('.me-epd:not(.minus)')).toHaveCount(0);
  const target = rows.nth(3);
  await target.click({ button: 'right' });
  const commands = await map.locator('#menu button').allTextContents();
  await page.keyboard.press('Escape');
  await pressAndHold(page, target);
  await expect(map.locator('#menu button')).toHaveText(commands);
  await menu(page, 'promote').click();
  await expect(rows.nth(3)).toHaveAttribute('style', /--level: 1/);
});

test('tab keyboard commands create a snapshot and cannot delete the selected topic', async ({ page }) => {
  await preferences(page, 14, false);
  const map = await enter(page, 'local');
  await logicSheet(page);
  const tabs = map.locator('#sheets button');
  await map.locator('.rhs .me-tpc').first().click();
  await tabs.nth(1).focus();
  await page.keyboard.press('Control+c');
  await page.keyboard.press('ArrowLeft');
  await expect(tabs.first()).toBeFocused();
  await page.keyboard.press('Control+v');
  await expect(tabs).toHaveText(['思维导图', '逻辑图 2', '逻辑图']);
  await page.keyboard.press('Control+PageDown');
  await expect(map.locator('#sheets [aria-selected=true]')).toHaveText('逻辑图');
  await tabs.nth(1).focus();
  await page.keyboard.press('Delete');
  await expect(map.locator('#modal strong')).toHaveText('逻辑图 2');
  await map.locator('#modal .destructive').click();
  await expect(tabs).toHaveCount(2);
  await expect(map.locator('.rhs .me-tpc')).toHaveCount(4);
});

async function fillTask(page: Page, index: number) {
  const map = editor(page);
  await map.locator('.rhs .me-tpc').nth(index).click();
  await map.locator('#task').click();
  const form = map.locator('#modal');
  await form.locator('[name=start]').fill('2028-02-28');
  await form.locator('[name=duration]').fill(index ? '3' : '2');
  await form.locator('[name=assignee]').fill(index ? '陈雨' : '张晨');
  if (index) await form.locator('[name=predecessor]').selectOption({ index: 1 });
  else await form.locator('[name=progress]').fill('50');
  return form;
}

async function dragControl(page: Page, handle: Locator, distance: number) {
  const box = (await handle.boundingBox())!;
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + distance, y, { steps: 10 });
  await page.mouse.up();
}

test('reschedules dependent tasks, rejects cycles and replaces only filtered topics', async ({ page }) => {
  await preferences(page, 14, false);
  await startWeb(page);
  const map = await enter(page, 'web');
  await logicSheet(page);
  const first = await fillTask(page, 0);
  await first.locator('.primary').click();
  const next = await fillTask(page, 1);
  await expect(next.locator('[name=start]')).toHaveValue('2028-03-01');
  await expect(next.locator('[name=due]')).toHaveValue('2028-03-03');
  await screenshot(page, 'web-dependency');
  await next.locator('.primary').click();
  await map.locator('.rhs .me-tpc').first().click();
  await map.locator('#task').click();
  await first.locator('[name=predecessor]').selectOption({ index: 1 });
  await first.locator('.primary').click();
  await expect(first.getByRole('alert')).toContainText('循环依赖');
  await first.locator('[data-action=cancel]').click();
  await map.locator('#gantt').click();
  const tasks = map.locator('.task-row');
  const progress = tasks.first().locator('.progress');
  await dragControl(page, progress, 30);
  await expect(progress).not.toHaveAttribute('aria-valuenow', '50');
  await tasks.first().locator('.duration').press('ArrowRight');
  await expect(tasks.nth(1)).toContainText('2028-03-02 – 2028-03-04');
  const dates = (await tasks.first().locator('small').boundingBox())!;
  const handle = (await tasks.first().locator('.duration').boundingBox())!;
  expect(handle.y).toBeGreaterThan(dates.y + dates.height);
  await screenshot(page, 'web-gantt');
  await first.locator('[data-action=close]').click();
  await expect(map.locator('#status')).toHaveText('已同步');
  await enter(page, 'web');
  await expect(map.locator('.rhs .me-tpc').nth(1)).toContainText('2028-03-02');
  await map.locator('.me-root .me-tpc').click();
  await page.keyboard.press('Control+f');
  await map.locator('#find').fill('分支主题');
  await map.locator('[name=filterTopics]').selectOption('task');
  await expect(map.locator('.outline-entry')).toHaveCount(2);
  await screenshot(page, 'web-task-filter');
  await map.locator('[data-action=replaceAll]').click();
  await first.locator('input').fill('排期');
  await first.locator('.primary').click();
  await expect(map.locator('.me-tpc .text').filter({ hasText: '排期' })).toHaveCount(2);
  await expect(map.locator('.me-tpc .text').filter({ hasText: '分支主题' })).toHaveCount(2);
});
