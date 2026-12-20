import { expect, test } from '@playwright/test';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';

test.use({ launchOptions: testBrowserLaunchOptions({ ignoreDefaultArgs: ['--hide-scrollbars'] }) });

for (const mode of ['local', 'remote']) {
  for (const appearance of [{ width: 1280, large: false, dark: false },
    { width: 680, large: true, dark: true }]) {
    const label = `desktop-${mode}-${appearance.dark ? 'dark-large' : 'light-default'}-${appearance.width}`;
    test(`${label} Android access and basic device reference`, async ({ page }) => {
      await page.setViewportSize({ width: appearance.width, height: 900 });
      if (mode === 'remote') {
        await page.addInitScript(() => Object.assign(window, { __TAURI_INTERNALS__: { invoke: async () => null } }));
      }
      const local = mode === 'local';
      await page.goto(`/e2e/computer-mentions-harness.html?mode=${mode}&android&${appearance.large ? 'large&dark' : ''}`);
      const editor = page.getByRole('textbox', { name: local ? '消息' : '聊天消息', exact: true });
      const popup = page.getByRole(local ? 'listbox' : 'menu', { name: '选择设备', exact: true });
      const rows = popup.getByRole(local ? 'option' : 'menuitem');
      await editor.fill('#@安卓');
      await expect(rows).toHaveCount(4);
      const viewport = local ? popup : popup.locator('../..');
      expect(await viewport.evaluate(el => ({
        color: getComputedStyle(el).scrollbarColor,
        width: getComputedStyle(el, '::-webkit-scrollbar').width,
        buttons: getComputedStyle(el, '::-webkit-scrollbar-button').display,
        thumb: getComputedStyle(el, '::-webkit-scrollbar-thumb').minHeight,
      }))).toEqual({ color: 'auto', width: '8px', buttons: 'none', thumb: '36px' });
      await expect(popup.locator('.lucide-smartphone')).toHaveCount(4);
      await expect(rows.filter({ hasText: '随身手机' })).toContainText('基础模式 · 执行系统命令需开启 Wi-Fi 调试');
      await expect(rows.filter({ hasText: 'Pixel 9' })).toContainText('Wi-Fi 调试已连接');
      await expect(rows.filter({ hasText: '测试手机' })).toContainText('Root 模式');
      await expect(rows.last()).toHaveAttribute(local ? 'aria-disabled' : 'disabled', local ? 'true' : '');
      expect(await rows.evaluateAll(nodes => nodes.every(row =>
        row.scrollWidth <= row.clientWidth + 1 && Array.from(row.querySelectorAll('small')).every(el =>
          el.scrollHeight <= el.clientHeight + 1 && el.scrollWidth <= el.clientWidth + 1)))).toBe(true);
      const path = `../../.codex-tmp/computer-mentions/${label}-android`;
      await page.screenshot({ path: `${path}.png` });
      await editor.fill('#@');
      await expect(rows).toHaveCount(7);
      expect(await viewport.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true);
      await rows.first().hover();
      await page.mouse.wheel(0, 850);
      await expect(rows.last()).toBeInViewport({ ratio: 0.95 });
      await page.screenshot({ path: `${path}-end.png` });
      await editor.fill('#@basic');
      await expect(rows).toHaveCount(1);
      expect(await viewport.evaluate(el => el.scrollHeight <= el.clientHeight)).toBe(true);
      await page.screenshot({ path: `${path}-basic.png` });
      if (appearance.large) await rows.first().click();
      else await editor.press('Enter');
      await expect(page.getByText('#@随身手机', { exact: true })).toBeVisible();
      await editor.fill('#@adb');
      await expect(rows).toHaveCount(1);
      await rows.first().click();
      await expect(page.getByText('#@Pixel 9', { exact: true })).toBeVisible();
      await expect(page.locator('.lucide-smartphone')).toHaveCount(2);
      await editor.fill('查看设备状态');
      await page.screenshot({ path: `${path}-selected.png` });
      if (local) await editor.press('Enter');
      else await page.getByRole('button', { name: '发送消息', exact: true }).click();
      await expect(page.locator('body')).toHaveAttribute('data-sent');
      const input = JSON.parse((await page.locator('body').getAttribute('data-sent'))!);
      expect(input.attachments).toEqual([
        { kind: 'computer', name: '随身手机', path: 'remote-computer://phone-basic' },
        { kind: 'computer', name: 'Pixel 9', path: 'remote-computer://phone-adb' },
      ]);
    });
    test(`${label} computer references filter, select and send`, async ({ page }) => {
      await page.setViewportSize({ width: appearance.width, height: 900 });
      if (mode === 'remote') {
        await page.addInitScript(() => Object.assign(window, { __TAURI_INTERNALS__: { invoke: async () => null } }));
      }
      await page.goto(`/e2e/computer-mentions-harness.html?mode=${mode}&${appearance.large ? 'large&dark' : ''}`);
      const editor = page.getByRole('textbox', { name: mode === 'local' ? '消息' : '聊天消息', exact: true });
      await expect(editor).toHaveAttribute(mode === 'local' ? 'data-placeholder' : 'placeholder', /#@ 引用设备/);
      await page.locator(mode === 'local' ? '.ssh-local-composer' : '.chat-composer').screenshot({
        path: `../../.codex-tmp/computer-mentions/${label}-placeholder.png`,
      });
      const prefix = appearance.large ? '＃＠' : '#@';
      await editor.fill(prefix);
      const popup = page.getByRole(mode === 'local' ? 'listbox' : 'menu',
        { name: '选择设备', exact: true });
      const options = popup.getByRole(mode === 'local' ? 'option' : 'menuitem');
      await expect(options).toHaveCount(3);
      await expect(options.nth(1)).toHaveAttribute(mode === 'local' ? 'aria-disabled' : 'disabled',
        mode === 'local' ? 'true' : '');
      expect((await popup.locator('..').boundingBox())!.width).toBeLessThanOrEqual(400);
      await page.screenshot({ path: `../../.codex-tmp/computer-mentions/${label}-candidates.png` });
      await editor.fill(`${prefix}dev-pc`); await expect(options).toHaveCount(1);
      if (appearance.large) await options.first().click();
      else await editor.press('Tab');
      await expect(page.getByText('#@开发电脑', { exact: true })).toBeVisible();
      await expect(page.locator('body')).not.toHaveAttribute('data-sent');
      await editor.fill('检查磁盘空间');
      await page.screenshot({ path: `../../.codex-tmp/computer-mentions/${label}-selected.png` });
      if (mode === 'local') await editor.press('Enter');
      else await page.getByRole('button', { name: '发送消息', exact: true }).click();
      await expect(page.locator('body')).toHaveAttribute('data-sent');
      const input = JSON.parse((await page.locator('body').getAttribute('data-sent'))!);
      expect(input.text).toBe('检查磁盘空间');
      expect(input.attachments).toEqual([{ kind: 'computer', name: '开发电脑', path: 'remote-computer://dev-pc-01' }]);
    });
  }
  test(`${mode} empty, failed and unavailable results do not send on Enter`, async ({ page }) => {
    for (const state of ['empty', 'fail', '']) {
      await page.goto(`/e2e/computer-mentions-harness.html?mode=${mode}&${state}`);
      const editor = page.getByRole('textbox', { name: mode === 'local' ? '消息' : '聊天消息', exact: true });
      await editor.fill(state ? '#@' : '#@office');
      await editor.press('Enter');
      await expect(page.locator('body')).not.toHaveAttribute('data-sent');
      await editor.press('Escape');
      await expect(page.getByRole(mode === 'local' ? 'listbox' : 'menu')).toHaveCount(0);
    }
  });
}
