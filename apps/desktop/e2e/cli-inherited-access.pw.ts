import { expect, test, type Page } from '@playwright/test';
import { localBackend, nativeShell } from './cli-gui-support';
import type { ModelSettingsSnapshot } from '../src/pages/codexGui/threadModelSettings';

async function openComposer(page: Page, mode: string, access: ModelSettingsSnapshot['access']) {
  await page.setViewportSize({ width: 1280, height: 820 });
  if (mode === 'local') await nativeShell(page);
  await localBackend(page);
  const child: ModelSettingsSnapshot = { threadId: 'codex-history', revision: 1,
    selection: { model: 'gpt-6', effort: 'high' }, access };
  await page.route('**/__codex_switch__/api/invoke', async route => {
    const { command, args } = route.request().postDataJSON();
    if (command !== 'codex_gui_model_settings' && command !== 'codex_gui_set_model_settings') {
      return route.fallback();
    }
    const result = args.threadId === child.threadId ? child
      : { threadId: args.threadId ?? null, selection: null, revision: 0 };
    if (command === 'codex_gui_set_model_settings') {
      result.selection = args.selection;
      if (args.access) result.access = args.access;
      result.revision++;
    }
    await route.fulfill({ json: { ok: true, result } });
  });
  await page.goto(`/e2e/cli-gui-harness.html?mode=${mode}&inheritedAccess&hub${mode === 'local' ? '&native' : ''}`);
  const select = () => page.getByRole('button', { name: '评审界面改动', exact: true }).click();
  const check = async (label: string, state: string) => {
    const button = page.getByRole('button', { name: new RegExp('^访问权限：' + label + '(权限)?$') });
    await expect(button).toBeVisible({ timeout: 20_000 });
    await button.click();
    const choice = page.getByRole('menuitemradio', { name: new RegExp(label) });
    await expect(choice).toBeChecked();
    await expect(page.locator('.ant-popover').filter({ has: choice })).toHaveCSS('opacity', '1');
    await expect(choice).toBeInViewport();
    await page.screenshot({ path: `../../.codex-tmp/inherited-access/${mode}-${state}.png`,
      animations: 'disabled', caret: 'initial' });
  };
  return { select, check, child };
}

for (const mode of ['local', 'remote', 'web']) {
  test(`${mode}: the destination can grant less access than the full-access default`, async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem('codex-switch:gui', JSON.stringify({ access: 'danger-full-access' }));
    });
    const { select, check } = await openComposer(page, mode, 'workspace-write');
    const full = page.getByRole('button', { name: /^访问权限：完全访问(权限)?$/ });
    await expect(full).toBeEnabled();
    await select();
    await check('帮我批准', 'limited');
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: '新对话', exact: true }).click();
    await expect(full).toBeEnabled();
  });

  test(`${mode}: tool-created conversation displays its granted access independently of the draft`, async ({ page }) => {
    const { select, check, child } = await openComposer(page, mode, 'danger-full-access');
    await select();
    await check('完全访问', 'full');
    await page.getByRole('menuitemradio', { name: /请求批准/ }).click();
    await expect.poll(() => child.access).toBe('read-only');
    await page.getByRole('button', { name: '新对话', exact: true }).click();
    await check('帮我批准', 'draft');
    await page.keyboard.press('Escape');
    await select();
    await check('请求批准', 'restricted');
  });
}
