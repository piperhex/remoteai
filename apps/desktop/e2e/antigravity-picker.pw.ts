import { test, expect, type Page } from '@playwright/test';

const id = `antigravity_${'a'.repeat(32)}`;

async function backend(page: Page) {
  let selection = { kind: 'none', id: '' };
  const switches: unknown[] = [];
  await page.route('**/__codex_switch__/api/invoke', async route => {
    const { command, args } = route.request().postDataJSON();
    let result: unknown = null;
    if (command === 'codex_gui_account_selection') result = selection;
    else if (command === 'list_accounts' || command === 'list_aggregate_apis') result = [];
    else if (command === 'list_providers') result = [{ id, name: 'Antigravity · user@example.test',
      kind: 'custom', model: 'gemini-test', models: ['gemini-test', 'claude-test'], active: false }];
    else if (command === 'codex_gui_switch_account') {
      await new Promise(resolve => setTimeout(resolve, 350));
      selection = args.selection; result = selection; switches.push(selection);
    } else if (command === 'codex_gui_events') result = { cursor: { streamId: 'fixture', sequence: 0 }, events: [] };
    else if (command === 'cli_gui_request') result = args.request.action === 'status'
      ? { status: 'missing', engine: args.request.engine } : [];
    await route.fulfill({ json: { ok: true, result } });
  });
  return switches;
}

for (const mode of ['local', 'remote', 'web']) for (const enlarged of [false, true]) {
  test(`${mode}: Antigravity across three CLI engines ${enlarged ? 'dark enlarged' : 'default'}`,
    async ({ page }, info) => {
      const errors: string[] = [];
      page.on('pageerror', error => errors.push(error.message));
      const switches = await backend(page);
      if (enlarged) await page.setViewportSize({ width: 900, height: 850 });
      await page.goto(`/e2e/unified-account-picker.html?mode=${mode}${enlarged ? '&dark&font=20' : ''}`);
      const trigger = page.getByRole('button', { name: /^切换 GUI 账户：/ });
      for (const engine of ['Codex', 'Claude', 'Gemini']) {
        await page.locator('.cli-gui-engine').click();
        await page.getByRole('menuitem', { name: `${engine} GUI`, exact: true }).click();
        await trigger.click();
        const list = page.getByRole('region', { name: '账户列表' });
        const account = list.getByRole('button', { name: /Antigravity/ });
        await expect(account).toBeEnabled();
        await expect(account).toContainText('gemini-test');
        if (await account.getAttribute('aria-pressed') !== 'true') {
          const beat = Number(await page.getByLabel('刷新次数').textContent());
          await account.click();
          await expect.poll(async () => Number(await page.getByLabel('刷新次数').textContent())).toBeGreaterThan(beat);
          await page.getByRole('textbox', { name: '消息' }).fill(`${engine} 输入检查`);
          await expect(list).toBeHidden();
          await trigger.click();
        }
        await expect(trigger).toContainText('Antigravity');
        await expect(account).toHaveAttribute('aria-pressed', 'true');
        await expect(list.locator('[aria-pressed="true"]')).toHaveCount(1);
        await expect.poll(() => page.locator('.ant-popover:visible').evaluateAll(elements =>
          elements.reduce((count, element) => count + element.getAnimations({ subtree: true }).length, 0))).toBe(0);
        await page.screenshot({ path: info.outputPath(`${mode}-${engine.toLowerCase()}-selected.png`),
          animations: 'disabled', fullPage: true });
        await page.keyboard.press('Escape');
      }
      expect(switches.length).toBeGreaterThanOrEqual(1);
      expect(switches.every(value => JSON.stringify(value) === JSON.stringify({ kind: 'provider', id }))).toBe(true);
      if (mode !== 'local') {
        await trigger.click();
        await page.getByRole('button', { name: '添加 / 更新 Antigravity 账户', exact: true }).click();
        const management = page.getByRole('dialog', { name: '添加 / 更新 Antigravity 账户', exact: true });
        await expect(management.getByRole('button', { name: '使用 Google 账户登录', exact: true })).toBeVisible();
        await management.getByRole('button', { name: '使用 Google 账户登录', exact: true }).click();
        const login = management.last();
        await login.getByRole('button', { name: /^使用 Google 账户登录/ }).click();
        await expect(login.getByLabel('授权返回链接', { exact: true })).toBeVisible();
        await page.screenshot({ path: info.outputPath(`${mode}-authorization-from-menu.png`), animations: 'disabled' });
        await login.getByLabel('授权返回链接', { exact: true })
          .fill('http://localhost:8085/callback?state=fixture-state&code=fixture-code');
        await login.getByRole('button', { name: '验证并保存' }).click();
        await expect(management).toHaveCount(1);
        await expect(management.locator('tr[data-row-key^="antigravity_"]')).toBeVisible();
        await page.screenshot({ path: info.outputPath(`${mode}-management-entry.png`), animations: 'disabled' });
        await management.getByRole('button', { name: 'Close', exact: true }).click();
      }
      expect(errors).toEqual([]);
    });
}
