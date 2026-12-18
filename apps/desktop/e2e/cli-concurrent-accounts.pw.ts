import { test, expect } from '@playwright/test';
import { resolve } from 'node:path';
import { localBackend } from './cli-gui-support';
import { accountThreads, poolSettings, poolUsage } from './concurrent-accounts-fixture';

const evidence = resolve('../../.codex-tmp/agenthub-accounts');
for (const mode of ['local', 'remote', 'web']) {
  for (const enlarged of [false, true]) {
    const label = mode + (enlarged ? '-dark-large' : '-light');
    test(`concurrent account pool and conversation quota ${label}`, async ({ page }) => {
      await page.setViewportSize(enlarged ? { width: 960, height: 840 } : { width: 1366, height: 850 });
      await localBackend(page, true, { threads: accountThreads });
      let settings = poolSettings;
      await page.route('**/__codex_switch__/api/invoke', route => {
        const { command, args } = route.request().postDataJSON();
        if (command === 'codex_gui_set_auto_switch_settings') settings = args.settings;
        if (['codex_gui_set_auto_switch_settings', 'codex_gui_auto_switch_settings'].includes(command)) {
          return route.fulfill({ json: { ok: true, result: settings } });
        }
        if (command !== 'codex_gui_usage_summary') return route.fallback();
        return route.fulfill({ json: { ok: true, result: poolUsage(args?.threadId, settings) } });
      });
      await page.goto(`/e2e/cli-gui-harness.html?mode=${mode}&concurrent${enlarged ? '&large&dark' : ''}`);
      const expand = page.getByRole('button', { name: '展开对话列表', exact: true });
      if (await expand.isVisible()) await expand.click();
      const thread = (index: number) => page.getByRole('button', { name: accountThreads[index].name!, exact: true });
      const trigger = page.getByRole('button').filter({ has: page.getByText('auto', { exact: true }) });
      const shot = (state: string) => page.screenshot({ path: resolve(evidence, `${label}-${state}.png`),
        animations: 'disabled' });
      await thread(0).click();
      await expect(trigger).toContainText('alex@example.comproauto74%1503.35/2031.55USD');
      await trigger.click();
      const list = page.locator('section[aria-label="账户列表"]');
      await expect(list.getByRole('button')).toHaveCount(3);
      await expect(list.locator('button[aria-pressed="true"]')).toHaveCount(3);
      await expect(list).toContainText('Team API');
      await expect(list).not.toContainText('disabled');
      await expect(list).not.toContainText('Other API');
      await list.getByText('robin@example.com').click();
      await expect(trigger).toContainText('alex@example.com');
      const badge = trigger.getByText('auto', { exact: true });
      const plan = trigger.getByText('pro', { exact: true });
      for (const property of ['font-size', 'line-height', 'padding', 'background-color', 'border-radius']) {
        await expect(badge).toHaveCSS(property, await plan.evaluate((el, prop) =>
          getComputedStyle(el).getPropertyValue(prop), property));
      }
      await expect(badge).toHaveCSS('color', enlarged ? 'rgb(255, 171, 89)' : 'rgb(182, 75, 0)');
      await page.mouse.move(1, 1);
      await shot('pool');
      const search = page.getByRole('textbox', { name: '搜索账号或 Provider' });
      await search.fill('disabled');
      await expect(list.getByRole('button')).toHaveCount(0);
      await search.press('Escape');
      await thread(1).click();
      await expect(trigger).toContainText('robin@example.comfreeauto42%8.40/20.00USD');
      await expect(trigger.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '42');
      await shot('second');
      await thread(2).click();
      await expect(trigger).toContainText('Team APIauto');
      await expect(trigger).not.toContainText('USD');
      await expect(trigger.getByRole('progressbar')).toHaveCount(0);
      await shot('fallback');
      await thread(0).click();
      await expect(trigger).toContainText('alex@example.comproauto74%1503.35/2031.55USD');
      if (mode !== 'web' && !enlarged) {
        for (const enabled of [false, true]) {
          await page.getByRole('button', { name: /alex@example.com/ }).click();
          if (enabled) await expect(list).toContainText('disabled@example.com');
          await page.locator('.ant-popover').getByRole('button', { name: 'Agent Hub 设置' }).click();
          const dialog = page.getByRole('dialog');
          await expect(dialog).toContainText('disabled@example.com');
          await dialog.getByRole('switch', { name: '自动切换账号' }).click();
          await dialog.getByRole('button', { name: /保\s*存/ }).click();
          await expect(trigger).toHaveCount(enabled ? 1 : 0, { timeout: 2500 });
        }
      }
    });
  }
}
