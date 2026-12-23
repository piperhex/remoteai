import { expect, type Page } from '@playwright/test';
import { resolve } from 'node:path';

const screenshots = resolve('../../.codex-tmp/task-pet/screenshots');
export const reminderMessage = '起身去倒一杯温水，活动一下肩膀和手腕。走到窗边看看远处的树，给自己几分钟的休息时间。回来后，请记得保存并备份今天的工作。';

async function verifyKeyboardPreview(page: Page, pet: Page, folder: string) {
  const reminder = pet.locator('.companion-pet-reminder');
  const bell = pet.locator('.companion-pet-reminder-bell');
  await page.evaluate(() => {
    localStorage.setItem('codex-switch:global-font-size', '24');
    localStorage.setItem('codex-switch:theme-mode', 'dark');
  });
  await expect(pet.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect.poll(() => pet.evaluate(() => parseFloat(getComputedStyle(document.documentElement).fontSize)))
    .toBeGreaterThan(20);
  await pet.locator('.companion-pet-trigger, .companion-pet-usage-tray').last().focus();
  await pet.keyboard.press('Tab');
  await expect(bell).toBeFocused();
  await expect(reminder.getByRole('status')).toHaveText(reminderMessage);
  await pet.keyboard.press('Tab');
  await expect(reminder).toBeFocused();
  await expect(reminder).toBeInViewport({ ratio: 1 });
  await pet.keyboard.press('PageDown');
  await expect.poll(() => reminder.evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight))
    .toBeLessThanOrEqual(1);
  await pet.screenshot({ path: folder + '-window-keyboard.png', omitBackground: true, caret: 'initial' });
  await pet.keyboard.press('Escape');
  await expect(pet.locator('.companion-pet-trigger')).toBeFocused();
  await expect(bell).toHaveCount(0);
  await page.evaluate(() => {
    localStorage.setItem('codex-switch:global-font-size', '14');
    localStorage.setItem('codex-switch:theme-mode', 'light');
  });
}

export async function verifyWindowReminder(page: Page, pet: Page, mode: 'local' | 'remote') {
  const enabled = page.getByRole('switch', { name: '时间提醒' });
  await enabled.click();
  const interval = page.getByRole('spinbutton', { name: '间隔分钟' });
  const input = page.getByRole('textbox', { name: '消息内容' });
  await input.fill(reminderMessage);
  const folder = resolve(screenshots, `desktop-${mode}-reminder`);
  await page.locator('.settings-card:visible').screenshot({ path: folder + '-window-settings.png' });
  const started = Date.now();
  await interval.fill('1');
  await interval.blur();
  const reminder = pet.locator('.companion-pet-reminder');
  const bell = pet.locator('button.companion-pet-reminder-bell');
  await expect(reminder).toBeVisible({ timeout: 75_000 });
  expect(Date.now() - started).toBeGreaterThanOrEqual(59_000);
  await expect.poll(() => pet.evaluate(() => window.petWindowFixture.width)).toBe(328);
  const { width, height } = await pet.evaluate(() => window.petWindowFixture);
  await pet.setViewportSize({ width, height });
  await expect(reminder).toBeInViewport({ ratio: 1 });
  await expect(reminder.getByRole('status')).toHaveText(reminderMessage);
  await expect(pet.locator('.companion-pet-status')).toBeVisible();
  await pet.screenshot({ path: folder + '-window-due.png', omitBackground: true });
  await input.fill('去会议室开会');
  await expect(reminder.getByRole('status')).toHaveText(reminderMessage);
  await expect(bell).toBeVisible({ timeout: 35_000 });
  expect(Date.now() - started).toBeGreaterThanOrEqual(89_000);
  await expect(reminder).toHaveCount(0);
  await expect.poll(() => pet.evaluate(() => window.petWindowFixture.width)).toBeLessThan(328);
  const compact = await pet.evaluate(() => window.petWindowFixture);
  await pet.setViewportSize({ width: compact.width, height: compact.height });
  await expect(bell).toBeInViewport({ ratio: 1 });
  await pet.screenshot({ path: folder + '-window-bell.png', omitBackground: true });
  await bell.hover();
  await expect.poll(() => pet.evaluate(() => window.petWindowFixture.width)).toBe(328);
  await pet.setViewportSize({ width, height });
  // The native window expands from the bottom right. Reposition the browser pointer at the same screen point.
  await bell.hover();
  await expect(reminder).toContainText(reminderMessage);
  await expect(reminder).toBeInViewport({ ratio: 1 });
  await reminder.hover();
  await pet.waitForTimeout(450);
  await expect(reminder).toBeVisible();
  await pet.screenshot({ path: folder + '-window-hover.png', omitBackground: true, caret: 'initial' });
  await pet.mouse.move(1, 1);
  await expect(reminder).toHaveCount(0);
  await expect(bell).toBeVisible();
  await verifyKeyboardPreview(page, pet, folder);
  await enabled.click();
  await expect(bell).toHaveCount(0);
  await expect(reminder).toHaveCount(0);
  await expect.poll(() => pet.evaluate(() => window.petWindowFixture.width)).toBeLessThan(328);
}
