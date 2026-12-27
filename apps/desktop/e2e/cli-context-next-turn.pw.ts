import { expect, test } from '@playwright/test';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';
import { localBackend, nativeShell } from './cli-gui-support';
import { runningFixtureThreads } from './running-conversations-fixture';

test.use({ launchOptions: testBrowserLaunchOptions({
  args: ['--blink-settings=caretBrowsingEnabled=true'], ignoreDefaultArgs: ['--hide-scrollbars'],
}) });

for (const mode of ['local', 'remote', 'web']) {
  for (const large of [false, true]) {
    const label = mode + (large ? '-dark-large' : '-light');
    test(label + ': save capacity without interrupting an active turn', async ({ page }, info) => {
      if (mode !== 'web') await nativeShell(page);
      const host = await localBackend(page, true, { threads: runningFixtureThreads() });
      await page.setViewportSize(large ? { width: 960, height: 850 } : { width: 1280, height: 900 });
      await page.goto('/e2e/cli-gui-harness.html?hub&running&mode=' + mode
        + (mode === 'local' ? '&native' : '') + (large ? '&large&dark' : ''));
      const expand = page.getByRole('button', { name: '展开对话列表', exact: true });
      if (await expand.isVisible()) await expand.click();
      await page.getByText('检查浏览器入口', { exact: true }).first().click();
      const running = page.getByRole('button', { name: /^(停止|暂停)生成$/ });
      await expect(running).toBeVisible();
      const usage = page.getByRole('button', { name: '查看上下文用量', exact: true });
      await usage.click();
      await page.getByRole('button', { name: '设置当前对话的上下文容量' }).click();
      const dialog = page.getByRole('dialog', { name: '对话上下文设置' });
      const field = dialog.getByRole('combobox', { name: '上下文容量（K Token）' });
      const save = dialog.getByRole('button', { name: /^保\s*存$/ });
      await expect(dialog).toContainText('新容量从下一轮开始使用，不会打断当前回复。');
      await field.fill('400');
      await expect(field).toHaveValue('400');
      await expect(save).toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
      await expect(field).not.toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
      const preset = page.locator('.ant-select-item-option').getByText('400K', { exact: true });
      await preset.click();
      await expect(preset).not.toBeVisible();
      await expect(field).toHaveValue('400');
      await field.focus();
      await page.screenshot({ path: info.outputPath(label + '-edit.png'), animations: 'disabled', caret: 'initial' });
      await save.click();
      await expect(page.getByText('上下文容量已保存，下一轮生效。', { exact: true })).toBeVisible();
      await expect(dialog).toHaveCount(0);
      await expect(running).toBeVisible();
      await page.screenshot({ path: info.outputPath(label + '-saved.png'), animations: 'disabled', caret: 'initial' });
      await usage.click();
      await expect(page.getByText('对话设置：400K Token', { exact: true })).toBeVisible();
      await expect(running).toBeVisible();
      expect(host.codexPrompts).toEqual([]);
    });
  }
}
