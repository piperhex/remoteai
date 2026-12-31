import { expect, test } from '@playwright/test';
import { diagnosticsUpdates, sessions } from './diagnostics-updates';

for (const mode of ['desktop-local', 'hosted-web'] as const) {
  test(`${mode}: interaction and session pushes continue while cloud sync is pending`, async ({ page }) => {
    let release = () => {};
    const gate = new Promise<void>(resolve => { release = resolve; });
    let syncCalls = 0;
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    const invoke = async (command: string): Promise<unknown> => {
      if (command === 'cloud_sync_accounts') { syncCalls++; await gate; return { uploaded: 0, downloaded: 0 }; }
      if (command === 'get_cloud_auth_state') return { enabled: true, authenticated: true, userId: 'fixture' };
      if (command === 'list_accounts') return [];
      if (command === 'get_app_info') return { version: 'test', codexHome: 'C:/fixture' };
      if (command === 'list_proxy_sessions') return [];
      return 1;
    };
    if (mode === 'desktop-local') {
      // The hosted marker takes precedence over the injected desktop bridge.
      await page.route('**/e2e/responsiveness-harness.html', async route => {
        const response = await route.fetch();
        const body = (await response.text()).replace('<meta name="codex-switch-runtime" content="hosted">', '');
        await route.fulfill({ response, body });
      });
    }
    const feed = await diagnosticsUpdates(page, {
      native: mode === 'desktop-local', invoke,
      snapshot: input => input.operation === 'proxySessions' ? sessions(1) : undefined,
    });
    await page.route('https://fonts.googleapis.com/**', route => route.abort());
    try {
      await page.goto('/e2e/responsiveness-harness.html');
      await page.evaluate(async () => {
        const modulePath = '/src/api/backend.ts';
        const api = await import(/* @vite-ignore */ modulePath);
        document.body.dataset.cloudSync = 'pending';
        void api.invoke('cloud_sync_accounts').then(() => { document.body.dataset.cloudSync = 'done'; });
        const state = await api.invoke('get_cloud_auth_state');
        document.body.dataset.authenticated = String(state.authenticated);
      });
      await expect.poll(() => syncCalls).toBe(1);
      await expect(page.locator('body')).toHaveAttribute('data-authenticated', 'true');
      await expect(page.getByText('Session 1', { exact: true })).toBeVisible();
      await page.getByLabel('Draft').fill('Editing during a slow cloud sync');
      for (let count = 0; count < 5; count++) {
        await page.getByRole('button', { name: `Click ${count}`, exact: true }).click({ timeout: 2_000 });
      }
      for (const count of [2, 3]) {
        await feed.push('proxySessions', sessions(count));
        await expect(page.getByText('Session ' + count, { exact: true })).toBeVisible();
      }
      await page.waitForTimeout(2_100);
      expect(feed.commands).not.toContain('list_proxy_sessions');
      expect(feed.count('proxySessions')).toBe(1);
      await expect(page.locator('body')).toHaveAttribute('data-cloud-sync', 'pending');
      await page.screenshot({ path: `../../.codex-tmp/task-b-${mode}-cloud-pending.png` });
      release();
      await expect(page.locator('body')).toHaveAttribute('data-cloud-sync', 'done');
      await expect(page.getByLabel('Draft')).toHaveValue('Editing during a slow cloud sync');
      expect(errors).toEqual([]);
      await page.getByRole('button', { name: 'Toggle sessions' }).click();
      await expect.poll(() => feed.count('proxySessions')).toBe(0);
      expect(feed.commands).not.toContain('list_proxy_sessions');
    } finally { release(); }
  });
}
