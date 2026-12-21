import { expect, test, type Page } from '@playwright/test';
import { resolve } from 'node:path';
import { longPress } from './project-browser-touch';

const screenshots = resolve('../../.codex-tmp/task-pet/screenshots');

async function settings(page: Page) {
  await page.goto('/');
  await page.getByRole('button', { name: '设置', exact: true }).click();
  await page.getByRole('link', { name: '宠物', exact: true }).click();
  return page.locator('#settings-pets');
}

test('shares pet reminders across windows and keeps the last valid interval', async ({ page, context }) => {
  test.setTimeout(150_000);
  await context.addInitScript(() => localStorage.setItem('codex-switch:language', 'zh'));
  await page.setViewportSize({ width: 1280, height: 820 });
  const group = await settings(page);
  await group.getByRole('switch', { name: '显示宠物' }).click();
  const enabled = group.getByRole('switch', { name: '时间提醒' });
  const minutes = group.getByRole('spinbutton', { name: '间隔分钟' });
  await expect(enabled).not.toBeChecked();
  await expect(minutes).toHaveCount(0);
  await enabled.click();
  await expect(minutes).toHaveValue('45');
  for (const invalid of ['0', '1.5', '1441', '']) {
    await minutes.fill('');
    if (invalid) await minutes.pressSequentially(invalid);
    await expect(group.getByRole('alert')).toContainText('1440');
    await minutes.blur();
    await expect(minutes).toHaveValue('45');
  }
  await minutes.fill('60');
  await minutes.press('Enter');
  const text = '起来站一站，喝口水吧！';
  await group.getByRole('textbox', { name: '消息内容' }).fill(text);
  await group.screenshot({ path: resolve(screenshots, 'desktop-local-reminder-settings.png') });
  const other = await context.newPage();
  await other.goto('/');
  const trigger = other.locator('.companion-pet-trigger');
  await expect(trigger).toBeVisible();
  await longPress(other, trigger, '宠物');
  const toggle = other.getByRole('menuitemcheckbox', { name: '时间提醒' });
  await expect(toggle).toBeChecked();
  await toggle.click();
  await expect(enabled).not.toBeChecked();
  await trigger.click({ button: 'right' });
  await expect(toggle).not.toBeChecked();
  await toggle.click();
  await expect(minutes).toHaveValue('60');
  await expect(group.getByRole('textbox', { name: '消息内容' })).toHaveValue(text);
});

async function verifyReminderBell(page: Page, text: string, displayed: number) {
  const reminder = page.locator('.companion-pet-reminder');
  const bell = page.locator('button.companion-pet-reminder-bell');
  await expect(bell).toBeVisible({ timeout: 35_000 });
  expect(Date.now() - displayed).toBeGreaterThanOrEqual(29_000);
  await expect(reminder).toHaveCount(0);
  await expect(bell).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: resolve(screenshots, 'desktop-local-reminder-bell.png') });
  await bell.hover();
  await expect(reminder).toContainText(text);
  await expect(reminder).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: resolve(screenshots, 'desktop-local-reminder-hover.png') });
  await page.mouse.move(1, 1);
  await expect(reminder).toHaveCount(0);
  await expect(bell).toBeVisible();
  await bell.click();
  await expect(bell).toHaveCount(0);
  await expect(reminder).toHaveCount(0);
  await page.mouse.move(1, 1);
}

test('defers a reminder during menu use, shows a bell and repeats after dismissal', async ({ page }) => {
  test.setTimeout(300_000);
  await page.setViewportSize({ width: 970, height: 800 });
  await page.addInitScript(() => {
    localStorage.setItem('codex-switch:language', 'zh');
    localStorage.setItem('codex-switch:global-font-size', '20');
    localStorage.setItem('codex-switch:theme-mode', 'dark');
  });
  const group = await settings(page);
  await group.getByRole('switch', { name: '显示宠物' }).click();
  await group.getByRole('switch', { name: '时间提醒' }).click();
  const interval = group.getByRole('spinbutton', { name: '间隔分钟' });
  const text = '起来站一站，喝口水吧！';
  await group.getByRole('textbox', { name: '消息内容' }).fill(text);
  await group.screenshot({ path: resolve(screenshots, 'desktop-local-reminder-large.png') });
  await interval.fill('1');
  await interval.press('Tab');
  await page.locator('.companion-pet-trigger').click({ button: 'right' });
  const pet = page.locator('.companion-pet');
  const reminder = pet.locator('.companion-pet-reminder');
  const menu = pet.getByRole('menu');
  await expect(menu).toBeVisible();
  await menu.screenshot({ path: resolve(screenshots, 'desktop-local-reminder-menu.png') });
  await page.waitForTimeout(61_000);
  await expect(menu).toBeVisible();
  await expect(reminder).toHaveCount(0);
  await page.mouse.move(1, 1);
  const displayed = Date.now();
  await page.keyboard.press('Escape');
  await expect(reminder.getByRole('status')).toHaveText(text);
  await expect(reminder).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: resolve(screenshots, 'desktop-local-reminder-due.png') });
  await verifyReminderBell(page, text, displayed);
  await expect(group.getByRole('switch', { name: '时间提醒' })).toBeChecked();
  await group.getByRole('textbox', { name: '消息内容' }).fill('');
  await expect(reminder.getByRole('status')).toHaveText('🧍 💧', { timeout: 40_000 });
  expect(Date.now() - displayed).toBeGreaterThanOrEqual(59_000);
  await reminder.screenshot({ path: resolve(screenshots, 'desktop-local-reminder-default.png') });
  const bell = pet.locator('button.companion-pet-reminder-bell');
  await expect(bell).toBeVisible({ timeout: 35_000 });
  await expect(reminder).toHaveCount(0);
  await group.getByRole('switch', { name: '时间提醒' }).click();
  await expect(bell).toHaveCount(0);
  await expect(reminder).toHaveCount(0);
});
