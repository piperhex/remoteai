import { expect, test } from '@playwright/test';

for (const mode of ['local', 'remote']) {
  for (const appearance of [{ width: 1280, large: false, dark: false },
    { width: 680, large: true, dark: true }]) {
    const label = `desktop-${mode}-${appearance.dark ? 'dark-large' : 'light-default'}-${appearance.width}`;
    test(`${label} computer references filter, select and send`, async ({ page }) => {
      await page.setViewportSize({ width: appearance.width, height: 900 });
      if (mode === 'remote') {
        await page.addInitScript(() => Object.assign(window, { __TAURI_INTERNALS__: { invoke: async () => null } }));
      }
      await page.goto(`/e2e/computer-mentions-harness.html?mode=${mode}&${appearance.large ? 'large&dark' : ''}`);
      const editor = page.getByRole('textbox', { name: mode === 'local' ? '消息' : '聊天消息', exact: true });
      await expect(editor).toHaveAttribute(mode === 'local' ? 'data-placeholder' : 'placeholder', /#@ 引用其他电脑/);
      await page.locator(mode === 'local' ? '.ssh-local-composer' : '.chat-composer').screenshot({
        path: `../../.codex-tmp/computer-mentions/${label}-placeholder.png`,
      });
      const prefix = appearance.large ? '＃＠' : '#@';
      await editor.fill(prefix);
      const popup = page.getByRole(mode === 'local' ? 'listbox' : 'menu',
        { name: mode === 'local' ? '主机列表' : '选择电脑', exact: true });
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
