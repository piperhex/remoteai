import { expect, test } from '@playwright/test';
import { cloudStorage, editTitle, enter, logicSheet, preferences, screenshot, startWeb } from './mind-map-support';

test('a second device reads all sheets and concurrent edits require choosing the version to retain',
  async ({ page, browser }) => {
    const storage = cloudStorage();
    const phone = await browser.newPage({ viewport: { width: 393, height: 810 }, hasTouch: true });
    try {
      await preferences(page, 14, false);
      await preferences(phone, 18, true);
      await startWeb(page, storage);
      await startWeb(phone, storage);
      const first = await enter(page, 'web');
      await logicSheet(page);
      await editTitle(page, '原始版本');
      await expect(first.locator('#status')).toHaveText('已同步');
      const second = await enter(phone, 'phone');
      await expect(second.locator('#sheets button')).toHaveCount(2);
      await expect(second.locator('h1')).toHaveText('思维导图');
      await second.locator('h1').tap();
      await second.locator('#menu [data-action=sheet]').last().tap();
      await expect(second.locator('.me-root .text')).toHaveText('原始版本');
      await editTitle(page, '桌面版本');
      await expect(first.locator('#status')).toHaveText('已同步');
      await editTitle(phone, '手机版本');
      await expect(second.locator('.conflict')).toBeVisible();
      await screenshot(phone, 'phone-conflict');
      await second.locator('#keep').tap();
      await expect(second.locator('#status')).toHaveText('已同步');
      await editTitle(page, '第二次修改');
      await expect(first.locator('.conflict')).toBeVisible();
      await screenshot(page, 'web-conflict');
      await first.locator('#accept').click();
      await expect(first.locator('#status')).toHaveText('已同步');
      await expect(first.locator('.me-root .text')).toHaveText('手机版本');
      await expect(first.locator('#sheets button')).toHaveCount(2);
    } finally {
      await phone.close();
    }
  });
